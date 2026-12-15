import { Op } from "sequelize";
import { Cobranca, Assinatura, Plano, Usuario } from "../../models/index.js";
import * as sumup from "./sumup.js";
import { registrarPagamentoAvulso } from "../financeiroService.js";
import { avisarCobranca } from "../whatsapp/fila.js";
import { hojeISO } from "../progressaoService.js";
import { env } from "../../config/env.js";
import { erroHttp, somenteDigitos } from "../../utils/http.js";
import { cpfValido } from "../../utils/cpf.js";

// Cobranças pela SumUp, pagas na página pública /pagar/:codigo.
// Cada tentativa (Pix, boleto, cartão) é um checkout da SumUp com referência
// "cobranca-<id>-<n>"; o cadastro do cartão usa "cartao-<id>-<n>" (não libera
// acesso). O acesso só é liberado depois de consultar o checkout na API.

const front = () => (env.frontendUrls[0] || "").replace(/\/$/, "");
const webhookUrl = () => (env.publicApiUrl ? `${env.publicApiUrl.replace(/\/$/, "")}/api/webhooks/sumup` : undefined);
const primeiroNome = (n) => String(n || "").trim().split(/\s+/)[0];

const carregar = async (codigo) => {
  const cobranca = await Cobranca.findOne({ where: { codigo: String(codigo || ""), provedor: "sumup" } });
  if (!cobranca) throw erroHttp(404, "Cobrança não encontrada.");
  const assinatura = await Assinatura.findByPk(cobranca.assinaturaId);
  const plano = await Plano.findByPk(assinatura.planoId);
  const usuario = await Usuario.findByPk(cobranca.usuarioId);
  return { cobranca, assinatura, plano, usuario };
};

const exigirAberta = (cobranca) => {
  if (cobranca.status === "paga") throw erroHttp(409, "Esta cobrança já está paga.");
  if (cobranca.status !== "pendente") throw erroHttp(410, "Esta cobrança não está mais disponível. Gere uma nova em Minha assinatura.");
};

const pessoa = (usuario, extra = {}) => ({ nome: usuario.nome, email: usuario.email, telefone: usuario.telefone, cpf: extra.cpf || usuario.cpf, endereco: extra.endereco });

const novaTentativa = async (cobranca, metodo, opcoes = {}) => {
  const n = (cobranca.tentativas?.length || 0) + 1;
  const prefixo = metodo === "cadastro_cartao" ? "cartao" : "cobranca";
  const checkout = await sumup.criarCheckout({
    referencia: `${prefixo}-${cobranca.id}-${n}`,
    valorCentavos: opcoes.valorCentavos ?? cobranca.valorCentavos,
    descricao: `Mentoria Aprova - ${cobranca.descricao}`,
    retornoWebhook: webhookUrl(),
    ...opcoes,
  });
  await cobranca.update({ tentativas: [...(cobranca.tentativas || []), { checkoutId: checkout.id, metodo, em: new Date().toISOString() }] });
  return checkout;
};

// ---------------------------------------------------- resultado de checkout
const STATUS = { SUCCESSFUL: "approved", FAILED: "rejected", REFUNDED: "refunded", CANCELLED: "rejected" };

// Consulta um checkout na SumUp e aplica o resultado (webhook e conferência).
export const processarCheckoutSumup = async (checkoutId) => {
  const r = sumup.resumoCheckout(await sumup.consultarCheckout(checkoutId));
  const m = /^cobranca-(\d+)-\d+$/.exec(r.referencia);
  if (!m) return { ignorado: "checkout sem cobrança (cadastro de cartão ou outro)" };
  const cobranca = await Cobranca.findByPk(Number(m[1]));
  if (!cobranca || cobranca.provedor !== "sumup") return { ignorado: "cobrança desconhecida" };
  let status = r.transacaoStatus ? STATUS[r.transacaoStatus] : null;
  if (r.status === "PAID" && !status) status = "approved";
  if (!status) return { pendente: true, status: r.status };
  // Pago a menor não libera (proteção contra checkout adulterado).
  if (status === "approved" && r.valorCentavos < cobranca.valorCentavos) {
    console.error(`[sumup] checkout ${checkoutId} pago com valor menor (${r.valorCentavos} < ${cobranca.valorCentavos})`);
    return { ignorado: "valor divergente" };
  }
  return registrarPagamentoAvulso({
    id: r.transacaoId || checkoutId,
    status,
    transaction_amount: r.valorCentavos / 100,
    payment_type_id: r.metodo,
    date_approved: status === "approved" ? new Date().toISOString() : null,
  }, cobranca.id);
};

// Confere as tentativas recentes de uma cobrança (o aluno voltou do pagamento
// ou o webhook atrasou).
const conferir = async (cobranca, limite = 3) => {
  for (const t of (cobranca.tentativas || []).filter((x) => x.metodo !== "cadastro_cartao").slice(-limite).reverse()) {
    try {
      await processarCheckoutSumup(t.checkoutId);
      await cobranca.reload();
      if (cobranca.status !== "pendente") return;
    } catch (e) {
      console.error(`[sumup] conferir checkout ${t.checkoutId}:`, e.message);
    }
  }
};

// ------------------------------------------------------- página pública
const ultimaConferencia = new Map();

export const dadosDaCobranca = async (codigo) => {
  const { cobranca, assinatura, plano, usuario } = await carregar(codigo);
  // Enquanto o aluno espera na tela, confere no máximo a cada 8 s.
  if (cobranca.status === "pendente" && cobranca.tentativas?.length && Date.now() - (ultimaConferencia.get(cobranca.id) || 0) > 8000) {
    if (ultimaConferencia.size > 5000) ultimaConferencia.clear();
    ultimaConferencia.set(cobranca.id, Date.now());
    await conferir(cobranca);
  }
  return {
    status: cobranca.status,
    descricao: cobranca.descricao,
    valorCentavos: cobranca.valorCentavos,
    venceEm: cobranca.venceEm,
    nome: primeiroNome(usuario.nome),
    precisaCpf: !cpfValido(usuario.cpf),
    salvarCartao: cobranca.salvarCartao,
    validoAte: assinatura.validoAte,
    metodos: cobranca.salvarCartao ? { cartao: true } : { pix: plano.aceitaPix, boleto: plano.aceitaBoleto, cartao: plano.aceitaCartaoAvulso },
    pix: cobranca.pix,
    boleto: cobranca.boleto,
  };
};

// CPF da cobrança: o da conta, se for válido. Só grava o informado na página
// quando a conta ainda não tem CPF (quem tem o link não troca o CPF de ninguém).
const cpfInformado = async (usuario, cpf) => {
  if (cpfValido(usuario.cpf)) return usuario.cpf;
  const c = somenteDigitos(cpf);
  if (!cpfValido(c)) throw erroHttp(422, "Informe um CPF válido.");
  await usuario.update({ cpf: c });
  return c;
};

export const gerarPix = async (codigo, { cpf } = {}) => {
  const { cobranca, plano, usuario } = await carregar(codigo);
  exigirAberta(cobranca);
  if (!plano.aceitaPix || cobranca.salvarCartao) throw erroHttp(422, "Pix não disponível para esta cobrança.");
  // O mesmo Pix serve por algumas horas; depois gera outro.
  if (cobranca.pix?.copiaECola && Date.now() - new Date(cobranca.pix.em).getTime() < 6 * 3_600_000) return cobranca.pix;
  const c = await cpfInformado(usuario, cpf);
  const checkout = await novaTentativa(cobranca, "pix");
  const pix = await sumup.processarPix(checkout.id, pessoa(usuario, { cpf: c }));
  if (!pix.copiaECola && !pix.qrUrl) throw erroHttp(502, "A SumUp não devolveu o Pix. Tente o boleto ou o cartão.");
  const dados = { copiaECola: pix.copiaECola, qrUrl: pix.qrUrl, checkoutId: checkout.id, em: new Date().toISOString() };
  await cobranca.update({ pix: dados });
  return dados;
};

export const gerarBoleto = async (codigo, { cpf, endereco } = {}) => {
  const { cobranca, plano, usuario } = await carregar(codigo);
  exigirAberta(cobranca);
  if (!plano.aceitaBoleto || cobranca.salvarCartao) throw erroHttp(422, "Boleto não disponível para esta cobrança.");
  if (cobranca.boleto?.url && (!cobranca.boleto.validoAte || new Date(cobranca.boleto.validoAte) > new Date())) return cobranca.boleto;
  const c = await cpfInformado(usuario, cpf);
  const e = endereco || {};
  const end = { cep: somenteDigitos(e.cep), logradouro: String(e.logradouro || "").trim(), complemento: String(e.complemento || "").trim(), cidade: String(e.cidade || "").trim(), uf: String(e.uf || "").trim().toUpperCase() };
  if (end.cep.length !== 8 || !end.logradouro || !end.cidade || !/^[A-Z]{2}$/.test(end.uf)) throw erroHttp(422, "Para o boleto, informe CEP, endereço, cidade e UF.");
  const checkout = await novaTentativa(cobranca, "boleto");
  const b = await sumup.processarBoleto(checkout.id, pessoa(usuario, { cpf: c, endereco: end }));
  if (!b.url && !b.linhaDigitavel) throw erroHttp(502, "A SumUp não devolveu o boleto. Tente o Pix ou o cartão.");
  const dados = { ...b, checkoutId: checkout.id, em: new Date().toISOString() };
  await cobranca.update({ boleto: dados });
  if (!usuario.endereco) await usuario.update({ endereco: `${end.logradouro}${end.complemento ? `, ${end.complemento}` : ""} - ${end.cidade}/${end.uf} - CEP ${end.cep}` });
  return dados;
};

// Cartão avulso: página da própria SumUp (vale 30 minutos).
export const pagarComCartao = async (codigo) => {
  const { cobranca, plano } = await carregar(codigo);
  exigirAberta(cobranca);
  if (!plano.aceitaCartaoAvulso || cobranca.salvarCartao) throw erroHttp(422, "Cartão não disponível para esta cobrança.");
  const checkout = await novaTentativa(cobranca, "cartao", { hosted: true, redirecionar: `${front()}/pagar/${cobranca.codigo}?retorno=1` });
  if (!checkout.hosted_checkout_url) throw erroHttp(502, "A SumUp não abriu a página do cartão. Tente de novo.");
  return { url: checkout.hosted_checkout_url };
};

// Cartão recorrente, passo 1: abre o cadastro do cartão (formulário da SumUp
// dentro da nossa página). Fora da Europa/EUA a SumUp valida com R$ 1,00.
export const iniciarCartaoSalvo = async (codigo) => {
  const { cobranca, assinatura, usuario } = await carregar(codigo);
  exigirAberta(cobranca);
  if (!cobranca.salvarCartao) throw erroHttp(422, "Esta cobrança não usa cartão salvo.");
  const clienteId = assinatura.clienteProvedorId || `aluno-${usuario.id}`;
  await sumup.garantirCliente(clienteId, pessoa(usuario));
  if (!assinatura.clienteProvedorId) await assinatura.update({ clienteProvedorId: clienteId });
  const checkout = await novaTentativa(cobranca, "cadastro_cartao", { valorCentavos: 100, clienteId, proposito: "SETUP_RECURRING_PAYMENT" });
  return { checkoutId: checkout.id };
};

const cobrarComToken = async (cobranca, assinatura) => {
  // Guarda a tentativa ANTES de cobrar: se a resposta da SumUp se perder,
  // a conferência ainda encontra o checkout (e não cobra de novo no dia seguinte).
  const checkout = await novaTentativa(cobranca, "cartao_salvo", { clienteId: assinatura.clienteProvedorId });
  try {
    await sumup.processarCheckout(checkout.id, { payment_type: "card", token: assinatura.cartaoToken, customer_id: assinatura.clienteProvedorId, credentials_on_file: { initiator: "merchant", usage: "recurring" } });
  } catch (e) {
    console.error(`[sumup] cobrança no cartão salvo (checkout ${checkout.id}):`, e.message);
  }
  return processarCheckoutSumup(checkout.id);
};

// Passo 2: guarda o cartão e cobra a mensalidade (um clique por vez).
const concluindo = new Set();
export const concluirCartaoSalvo = async (codigo, checkoutId) => {
  if (concluindo.has(codigo)) throw erroHttp(409, "Já estamos processando este cartão. Aguarde alguns segundos.");
  concluindo.add(codigo);
  try {
    return await concluirCartaoSalvoInterno(codigo, checkoutId);
  } finally {
    concluindo.delete(codigo);
  }
};

const concluirCartaoSalvoInterno = async (codigo, checkoutId) => {
  const { cobranca, assinatura } = await carregar(codigo);
  exigirAberta(cobranca);
  if (!(cobranca.tentativas || []).some((t) => t.checkoutId === checkoutId && t.metodo === "cadastro_cartao")) throw erroHttp(404, "Cadastro de cartão não encontrado.");
  const r = sumup.resumoCheckout(await sumup.consultarCheckout(checkoutId));
  let token = r.token;
  if (!token) {
    const lista = await sumup.listarCartoes(assinatura.clienteProvedorId).catch(() => null);
    const cartoes = Array.isArray(lista) ? lista : Array.isArray(lista?.items) ? lista.items : [];
    token = cartoes.filter((c) => c.active !== false).pop()?.token || null;
  }
  if (!token) throw erroHttp(422, "Não foi possível salvar o cartão. Confira os dados e tente de novo.");
  await assinatura.update({ cartaoToken: token });
  await cobrarComToken(cobranca, assinatura);
  await cobranca.reload();
  if (cobranca.status !== "paga") throw erroHttp(402, "O cartão foi salvo, mas a cobrança não foi aprovada. Tente outro cartão.");
  return { status: cobranca.status };
};

// ------------------------------------------------------- rotina diária
export const rotinaSumup = async () => {
  const hoje = hojeISO();
  const resumo = { mensalidadesCobradas: 0, mensalidadesRecusadas: 0, conferidas: 0 };

  // Mensalidade no cartão salvo: no vencimento e, se recusar, uma vez por dia
  // durante a tolerância (depois disso a rotina geral bloqueia).
  const devidas = await Assinatura.findAll({
    where: {
      provedor: "sumup", forma: "cartao_recorrente", renovacaoAutomatica: true, status: ["ativa", "atrasada"],
      cartaoToken: { [Op.ne]: null }, validoAte: { [Op.lte]: hoje },
      [Op.or]: [{ ultimaTentativaCartao: null }, { ultimaTentativaCartao: { [Op.lt]: hoje } }],
    },
  });
  for (const a of devidas) {
    try {
      await a.update({ ultimaTentativaCartao: hoje });
      let cobranca = await Cobranca.findOne({ where: { assinaturaId: a.id, status: "pendente", renovacao: true } });
      if (!cobranca) {
        const { criarCobranca } = await import("../financeiroService.js");
        cobranca = await criarCobranca(a, await Plano.findByPk(a.planoId), await Usuario.findByPk(a.usuarioId), { renovacao: true, venceEm: a.validoAte });
      }
      await cobrarComToken(cobranca, a);
      await cobranca.reload();
      if (cobranca.status === "paga") resumo.mensalidadesCobradas++;
      else {
        resumo.mensalidadesRecusadas++;
        const chave = `recusada:${a.validoAte}`;
        if (!a.avisos?.[chave]) {
          await avisarCobranca(a.usuarioId, "cobranca_recusada", { link: cobranca.checkoutUrl, referencia: `${a.id}:${chave}` });
          await a.update({ avisos: { ...(a.avisos || {}), [chave]: hoje } });
        }
      }
    } catch (e) {
      console.error(`[sumup] mensalidade da assinatura ${a.id}:`, e.message);
    }
  }

  // Conferência: cobranças com tentativas recentes ainda abertas.
  const abertas = await Cobranca.findAll({ where: { provedor: "sumup", status: "pendente", updatedAt: { [Op.gte]: new Date(Date.now() - 10 * 86_400_000) } } });
  for (const c of abertas) {
    if (!(c.tentativas || []).length) continue;
    await conferir(c, 2);
    if (c.status !== "pendente") resumo.conferidas++;
  }
  return resumo;
};
