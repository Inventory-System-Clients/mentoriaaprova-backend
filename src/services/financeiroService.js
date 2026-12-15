import crypto from "crypto";
import { Op } from "sequelize";
import { sequelize } from "../database/connection.js";
import { Plano, Cupom, Assinatura, Pagamento, WebhookEvento, Matricula, Mentoria, Usuario, Notificacao, Cobranca } from "../models/index.js";
import * as mp from "./pagamentos/mercadoPago.js";
import * as sumup from "./pagamentos/sumup.js";
import { somarMeses, somarDias, inicioDoNovoPeriodo, fimDoAcesso, situacao, diasEntre } from "./pagamentos/periodos.js";
import { lerGrupo } from "./configuracaoService.js";
import { erroHttp, paginacao, respostaPaginada } from "../utils/http.js";
import { env } from "../config/env.js";
import { hojeISO } from "./progressaoService.js";
import { avisarCobranca } from "./whatsapp/fila.js";

// Planos, cupons, assinaturas, cobranças e pagamentos.
//
// Duas formas de pagar um plano:
// - "avulso" (Checkout Pro: Pix, boleto ou cartão): cada pagamento libera
//   "periodoMeses" de acesso. Perto do fim, o sistema gera a renovação e avisa.
// - "cartao_recorrente" (assinatura do Mercado Pago): o cartão é cobrado
//   sozinho a cada "recorrenteFrequenciaMeses".
//
// O acesso vale até "validoAte" + tolerância (Configurações › Cobrança). Ele
// só avança com pagamento confirmado na API do Mercado Pago (webhook), nunca
// pelo retorno do navegador.

const front = () => (env.frontendUrls[0] || "").replace(/\/$/, "");
const dataBR = (iso) => (iso ? iso.split("-").reverse().join("/") : "");
const reais = (c) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
// Banco das vendas novas (Financeiro › Integração).
export const provedorAtual = async () => (await lerGrupo("pagamentos")).provedor;
export const linkPublico = (cobranca) => `${front()}/pagar/${cobranca.codigo}`;
const configCobranca = async () => {
  const c = await lerGrupo("cobranca");
  return { tolerancia: c.bloquearAcessoInadimplente ? c.diasToleranciaInadimplencia : 3650, diasAviso: c.diasAvisoVencimento };
};

// ------------------------------------------------------------------- planos

const FREQUENCIAS = [1, 2, 3, 6, 12];

const validarPlano = (dados) => {
  const valor = Number(dados.valorCentavos);
  if (!String(dados.nome || "").trim()) throw erroHttp(422, "Informe o nome do plano.");
  if (!Number.isInteger(valor) || valor < 100) throw erroHttp(422, "Valor inválido (mínimo R$ 1,00).");
  const periodo = Number(dados.periodoMeses || dados.frequenciaMeses || 1);
  if (!FREQUENCIAS.includes(periodo)) throw erroHttp(422, "O acesso por pagamento deve ser de 1, 2, 3, 6 ou 12 meses.");
  const recorrente = dados.recorrenteValorCentavos === null || dados.recorrenteValorCentavos === "" || dados.recorrenteValorCentavos === undefined ? null : Number(dados.recorrenteValorCentavos);
  if (recorrente !== null && (!Number.isInteger(recorrente) || recorrente < 100)) throw erroHttp(422, "Valor da cobrança no cartão inválido.");
  const freqRec = Number(dados.recorrenteFrequenciaMeses || 1);
  if (!FREQUENCIAS.includes(freqRec)) throw erroHttp(422, "Frequência do cartão deve ser 1, 2, 3, 6 ou 12 meses.");
  const parcelas = Math.min(12, Math.max(1, Number(dados.parcelasMax) || 1));
  const aceitaPix = dados.aceitaPix !== false;
  const aceitaBoleto = dados.aceitaBoleto !== false;
  const aceitaCartaoAvulso = dados.aceitaCartaoAvulso !== false;
  if (!aceitaPix && !aceitaBoleto && !aceitaCartaoAvulso && recorrente === null) throw erroHttp(422, "Escolha pelo menos uma forma de pagamento.");
  return {
    nome: String(dados.nome).trim().slice(0, 120),
    descricao: dados.descricao ? String(dados.descricao).slice(0, 2000) : null,
    valorCentavos: valor,
    frequenciaMeses: periodo,
    periodoMeses: periodo,
    aceitaPix,
    aceitaBoleto,
    aceitaCartaoAvulso,
    parcelasMax: parcelas,
    recorrenteValorCentavos: recorrente,
    recorrenteFrequenciaMeses: freqRec,
    renovacaoAutomatica: dados.renovacaoAutomatica !== false,
    mentoriaIds: [].concat(dados.mentoriaIds || []).map(Number).filter(Boolean),
    beneficios: [].concat(dados.beneficios || []).map(String).filter(Boolean).slice(0, 12),
    ativo: dados.ativo !== false,
    ordem: Number(dados.ordem) || 0,
  };
};

// Formas de pagamento oferecidas por um plano (para as telas de compra).
export const opcoesDoPlano = (p) => {
  const opcoes = [];
  if (p.aceitaPix || p.aceitaBoleto || p.aceitaCartaoAvulso) {
    opcoes.push({
      forma: "avulso", valorCentavos: p.valorCentavos, periodoMeses: p.periodoMeses, parcelasMax: p.aceitaCartaoAvulso ? p.parcelasMax : 1,
      metodos: { pix: p.aceitaPix, boleto: p.aceitaBoleto, cartao: p.aceitaCartaoAvulso },
    });
  }
  if (p.recorrenteValorCentavos) opcoes.push({ forma: "cartao_recorrente", valorCentavos: p.recorrenteValorCentavos, frequenciaMeses: p.recorrenteFrequenciaMeses });
  return opcoes;
};

const comOpcoes = (p, mentorias) => ({
  ...p.get({ plain: true }),
  opcoes: opcoesDoPlano(p),
  ...(mentorias ? { mentorias: p.mentoriaIds.length ? mentorias.filter((m) => p.mentoriaIds.includes(m.id)) : [] } : {}),
});

export const planos = {
  listar: async (apenasAtivos, { comMentorias = false } = {}) => {
    const lista = await Plano.findAll({ where: apenasAtivos ? { ativo: true } : {}, order: [["ordem", "ASC"], ["valorCentavos", "ASC"]] });
    const mentorias = comMentorias ? await Mentoria.findAll({ where: { status: "ativa" }, attributes: ["id", "nome", "imagemUrl", "banca", "cargo"], raw: true }) : null;
    return lista.map((p) => comOpcoes(p, mentorias));
  },
  criar: (dados) => Plano.create(validarPlano(dados)),
  atualizar: async (id, dados) => {
    const plano = await Plano.findByPk(id);
    if (!plano) throw erroHttp(404, "Plano não encontrado.");
    // Valor novo vale para novas compras e renovações; assinaturas no cartão
    // mudam só por "alterar plano".
    return plano.update(validarPlano({ ...plano.get({ plain: true }), ...dados }));
  },
};

// Mentorias que um plano libera (lista vazia = todas as ativas).
const mentoriasDoPlano = async (plano, transaction) => (plano?.mentoriaIds?.length
  ? plano.mentoriaIds.map(Number)
  : (await Mentoria.findAll({ where: { status: "ativa" }, attributes: ["id"], raw: true, transaction })).map((m) => m.id));

// Mentorias já cobertas pelas assinaturas em vigor do aluno: { mentoriaId -> nome do plano }.
const coberturaVigente = async (usuarioId) => {
  const vigentes = await Assinatura.findAll({ where: { usuarioId, status: ["ativa", "atrasada"] }, include: [{ model: Plano }] });
  const cobertura = new Map();
  for (const v of vigentes) for (const m of await mentoriasDoPlano(v.Plano)) cobertura.set(m, v.Plano?.nome || "atual");
  return cobertura;
};

const matriculasAtivas = async (usuarioId) => new Set((await Matricula.findAll({
  where: { usuarioId, status: "ativa", [Op.or]: [{ dataFim: null }, { dataFim: { [Op.gte]: hojeISO() } }] },
  attributes: ["mentoriaId"], raw: true,
})).map((m) => m.mentoriaId));

// Planos à venda para este aluno. Ele pode ter várias assinaturas, desde que
// não liberem a mesma mentoria duas vezes ("bloqueio" explica por quê).
export const planosParaAluno = async (usuarioId) => {
  const [lista, cobertura, ativas] = await Promise.all([planos.listar(true, { comMentorias: true }), coberturaVigente(usuarioId), matriculasAtivas(usuarioId)]);
  const todas = (await Mentoria.findAll({ where: { status: "ativa" }, attributes: ["id"], raw: true })).map((m) => m.id);
  return lista.map((p) => {
    const ids = p.mentoriaIds.length ? p.mentoriaIds.map(Number) : todas;
    const comum = ids.find((m) => cobertura.has(m));
    return {
      ...p,
      bloqueio: comum ? `Você já tem esta mentoria pela assinatura “${cobertura.get(comum)}”.` : null,
      jaTenho: ids.length > 0 && ids.every((m) => ativas.has(m)),
    };
  });
};

// Mentorias à venda que o aluno ainda não tem, com os planos que as liberam.
export const mentoriasDisponiveis = async (usuarioId) => {
  const [planosAluno, ativas] = await Promise.all([planosParaAluno(usuarioId), matriculasAtivas(usuarioId)]);
  const mentorias = await Mentoria.findAll({
    where: { status: "ativa", id: { [Op.notIn]: [...ativas, 0] } },
    attributes: ["id", "nome", "descricao", "imagemUrl", "banca", "cargo", "videoApresentacao"],
    order: [["nome", "ASC"]],
  });
  if (!mentorias.length) return [];
  const [metas] = await sequelize.query(
    `SELECT mentoria_id AS "mentoriaId", COUNT(*)::int AS n FROM metas WHERE mentoria_id IN (:ids) AND status NOT IN ('removido_legado','inativa') GROUP BY 1`,
    { replacements: { ids: mentorias.map((m) => m.id) } },
  );
  const nMetas = new Map(metas.map((l) => [l.mentoriaId, l.n]));
  return mentorias
    .map((m) => ({
      ...m.get({ plain: true }),
      metas: nMetas.get(m.id) || 0,
      planos: planosAluno.filter((p) => !p.bloqueio && (!p.mentoriaIds.length || p.mentoriaIds.map(Number).includes(m.id))),
    }))
    .filter((m) => m.planos.length);
};

// ------------------------------------------------------------------- cupons

export const cupons = {
  listar: () => Cupom.findAll({ order: [["createdAt", "DESC"]] }),
  salvar: async (dados, id) => {
    const campos = {
      codigo: dados.codigo,
      tipo: dados.tipo,
      valor: Number(dados.valor),
      validoAte: dados.validoAte || null,
      usosMaximos: dados.usosMaximos ? Number(dados.usosMaximos) : null,
      ativo: dados.ativo !== false,
    };
    if (!/^[A-Z0-9_-]{3,40}$/i.test(String(campos.codigo || ""))) throw erroHttp(422, "Código do cupom: 3 a 40 letras/números.");
    if (!["percentual", "fixo"].includes(campos.tipo)) throw erroHttp(422, "Tipo de cupom inválido.");
    if (campos.tipo === "percentual" && !(campos.valor > 0 && campos.valor <= 100)) throw erroHttp(422, "Percentual entre 1 e 100.");
    if (campos.tipo === "fixo" && !(campos.valor > 0)) throw erroHttp(422, "Desconto fixo em centavos maior que zero.");
    if (id) {
      const cupom = await Cupom.findByPk(id);
      if (!cupom) throw erroHttp(404, "Cupom não encontrado.");
      return cupom.update(campos);
    }
    return Cupom.create(campos);
  },
};

const aplicarCupom = async (codigo, valorCentavos) => {
  if (!codigo) return { valor: valorCentavos, cupom: null };
  const cupom = await Cupom.findOne({ where: { codigo: String(codigo).trim().toUpperCase(), ativo: true } });
  const vencido = cupom?.validoAte && new Date(cupom.validoAte).toISOString().slice(0, 10) < hojeISO();
  if (!cupom || vencido || (cupom.usosMaximos && cupom.usos >= cupom.usosMaximos)) {
    throw erroHttp(422, "Cupom inválido ou expirado.");
  }
  const desconto = cupom.tipo === "percentual" ? Math.round((valorCentavos * cupom.valor) / 100) : cupom.valor;
  return { valor: Math.max(100, valorCentavos - desconto), cupom };
};

export const simular = async (planoId, codigoCupom, forma) => {
  const plano = await Plano.findOne({ where: { id: planoId, ativo: true } });
  if (!plano) throw erroHttp(404, "Plano não encontrado.");
  const opcoes = opcoesDoPlano(plano);
  const opcao = (forma && opcoes.find((o) => o.forma === forma)) || (!forma && opcoes[0]);
  if (!opcao) throw erroHttp(422, "Forma de pagamento não disponível neste plano.");
  const { valor, cupom } = await aplicarCupom(codigoCupom, opcao.valorCentavos);
  return { plano: comOpcoes(plano), opcao, valorOriginalCentavos: opcao.valorCentavos, valorCentavos: valor, cupom: cupom?.codigo || null, cupomRegistro: cupom };
};

// ------------------------------------------------------------- cobranças

// Cria uma cobrança avulsa (preferência do Checkout Pro) para a assinatura.
export const criarCobranca = async (assinatura, plano, usuario, { renovacao = false, venceEm = null } = {}) => {
  const recorrente = assinatura.forma === "cartao_recorrente";
  const meses = recorrente ? plano.recorrenteFrequenciaMeses : plano.periodoMeses;
  // Renovação: preço atual do plano (o cupom vale só para a primeira cobrança).
  let valor = assinatura.valorCentavos;
  if (renovacao) {
    valor = (recorrente ? plano.recorrenteValorCentavos : plano.valorCentavos) || assinatura.valorCentavos;
    if (valor !== assinatura.valorCentavos) await assinatura.update({ valorCentavos: valor });
  }
  const cobranca = await Cobranca.create({
    assinaturaId: assinatura.id, usuarioId: usuario.id, valorCentavos: valor, renovacao, venceEm,
    provedor: assinatura.provedor, codigo: crypto.randomBytes(18).toString("base64url"), salvarCartao: recorrente,
    descricao: `${plano.nome} · ${recorrente ? "mensalidade no cartão" : `${meses === 12 ? "1 ano" : meses === 1 ? "1 mês" : `${meses} meses`} de acesso`}${renovacao ? " (renovação)" : ""}`,
  });
  // SumUp: a cobrança é paga na nossa página /pagar/:codigo (Pix, boleto ou
  // cartão gerados na hora). O link vale até ser paga.
  if (assinatura.provedor === "sumup") {
    await cobranca.update({ checkoutUrl: linkPublico(cobranca) });
    return cobranca;
  }
  // Pix e boleto ficam válidos até alguns dias depois do vencimento (cobre a tolerância).
  const limite = venceEm ? new Date(`${somarDias(venceEm, 10)}T23:59:00-03:00`) : new Date(Date.now() + 7 * 86_400_000);
  const pref = await mp.criarPreferencia({
    referencia: `cobranca-${cobranca.id}`,
    titulo: `Mentoria Aprova - ${cobranca.descricao}`,
    valorCentavos: cobranca.valorCentavos,
    pagador: { email: usuario.email, nome: usuario.nome, cpf: usuario.cpf },
    metodos: { pix: plano.aceitaPix, boleto: plano.aceitaBoleto, cartao: plano.aceitaCartaoAvulso },
    parcelasMax: plano.aceitaCartaoAvulso ? plano.parcelasMax : 1,
    urlRetorno: `${front()}/aluno/assinatura?retorno=1`,
    expiraEm: limite,
  });
  await cobranca.update({ preferenciaId: pref.id, checkoutUrl: pref.init_point });
  return cobranca;
};

// ------------------------------------------------------------- assinaturas

export const assinar = async (usuario, { planoId, forma, cupom: codigoCupom }, { criadaPor = null } = {}) => {
  const { plano: dadosPlano, opcao, valorCentavos, cupomRegistro: cupom } = await simular(planoId, codigoCupom, forma);
  const plano = await Plano.findByPk(dadosPlano.id);
  const aluno = await Usuario.findByPk(usuario.id);
  // Mesmo pedido nas últimas 24 h: reaproveita o link (evita duas cobranças).
  const provedor = await provedorAtual();
  const pendente = await Assinatura.findOne({ where: { usuarioId: aluno.id, planoId: plano.id, forma: opcao.forma, provedor, status: "pendente", valorCentavos, createdAt: { [Op.gte]: new Date(Date.now() - 24 * 3600_000) } }, order: [["id", "DESC"]] });
  if (pendente?.checkoutUrl) return { assinaturaId: pendente.id, checkoutUrl: pendente.checkoutUrl };
  // Pode ter várias assinaturas, desde que não liberem a mesma mentoria.
  const alvo = new Set(await mentoriasDoPlano(plano));
  const cobertura = await coberturaVigente(aluno.id);
  const repetida = [...alvo].find((m) => cobertura.has(m));
  if (repetida) {
    const nome = (await Mentoria.findByPk(repetida, { attributes: ["nome"] }))?.nome;
    throw erroHttp(409, `Você já tem acesso a ${nome || "esta mentoria"} pela assinatura “${cobertura.get(repetida)}”. Para trocar de plano, fale com a equipe ou cancele a atual.`);
  }
  // Reserva o uso do cupom já (dois pedidos juntos não passam do limite).
  if (cupom) {
    const [reservado] = await Cupom.update({ usos: sequelize.literal("usos + 1") }, { where: { id: cupom.id, ...(cupom.usosMaximos ? { usos: { [Op.lt]: cupom.usosMaximos } } : {}) } });
    if (!reservado) throw erroHttp(422, "Cupom esgotado.");
  }
  // Assinatura antiga bloqueada das mesmas mentorias: encerra (a nova substitui).
  const antigas = await Assinatura.findAll({ where: { usuarioId: aluno.id, status: "inadimplente" }, include: [{ model: Plano }] });
  for (const v of antigas) {
    if (!(await mentoriasDoPlano(v.Plano)).some((m) => alvo.has(m))) continue;
    await Cobranca.update({ status: "cancelada" }, { where: { assinaturaId: v.id, status: "pendente" } });
    await v.update({ status: "encerrada", renovacaoAutomatica: false });
    if (v.provedor === "mercadopago" && v.forma === "cartao_recorrente" && v.provedorId) mp.cancelarAssinatura(v.provedorId).catch((e) => console.error("[mercadopago] cancelar antiga:", e.message));
  }

  const assinatura = await Assinatura.create({
    usuarioId: aluno.id, planoId: plano.id, valorCentavos, cupomId: cupom?.id || null, status: "pendente", provedor,
    forma: opcao.forma, renovacaoAutomatica: opcao.forma === "cartao_recorrente" || plano.renovacaoAutomatica, criadaPor,
  });
  let checkoutUrl;
  try {
    if (provedor === "sumup") {
      const cobranca = await criarCobranca(assinatura, plano, aluno);
      checkoutUrl = cobranca.checkoutUrl;
      await assinatura.update({ checkoutUrl });
    } else if (opcao.forma === "cartao_recorrente") {
      const criada = await mp.criarAssinatura({
        referencia: `assinatura-${assinatura.id}`,
        email: aluno.email,
        motivo: `Mentoria Aprova - ${plano.nome}`,
        valorCentavos,
        frequenciaMeses: opcao.frequenciaMeses,
        urlRetorno: `${front()}/aluno/assinatura?retorno=1`,
      });
      checkoutUrl = criada.init_point;
      await assinatura.update({ provedorId: criada.id, checkoutUrl });
    } else {
      const cobranca = await criarCobranca(assinatura, plano, aluno);
      checkoutUrl = cobranca.checkoutUrl;
      await assinatura.update({ checkoutUrl });
    }
  } catch (erro) {
    // O banco recusou: não deixa uma assinatura "aguardando pagamento" sem link.
    await Cobranca.destroy({ where: { assinaturaId: assinatura.id } });
    await assinatura.destroy();
    if (cupom) await Cupom.decrement("usos", { where: { id: cupom.id } });
    throw erro;
  }
  return { assinaturaId: assinatura.id, checkoutUrl };
};

// Link para pagar o que está em aberto (renovação, atraso ou bloqueio).
export const linkDePagamento = async (usuario, assinaturaId, { comoEquipe = false } = {}) => {
  const assinatura = await Assinatura.findOne({ where: { id: assinaturaId, ...(comoEquipe ? {} : { usuarioId: usuario.id }) } });
  if (!assinatura) throw erroHttp(404, "Assinatura não encontrada.");
  if (["cancelada", "encerrada"].includes(assinatura.status)) throw erroHttp(409, "Esta assinatura foi cancelada. Escolha um plano para assinar de novo.");
  // Nunca paga e criada em outro banco: passa para o banco atual.
  const atual = await provedorAtual();
  if (assinatura.status === "pendente" && !assinatura.validoAte && assinatura.provedor !== atual) {
    await Cobranca.update({ status: "cancelada" }, { where: { assinaturaId: assinatura.id, status: "pendente" } });
    await assinatura.update({ provedor: atual, provedorId: null, checkoutUrl: null });
  }
  if (assinatura.forma !== "avulso" && assinatura.provedor !== "sumup") {
    if (assinatura.checkoutUrl) return { checkoutUrl: assinatura.checkoutUrl, cartao: true };
    throw erroHttp(409, "Esta assinatura não tem link de pagamento. Escolha o plano de novo para assinar.");
  }
  const aberta = await Cobranca.findOne({ where: { assinaturaId: assinatura.id, status: "pendente" }, order: [["id", "DESC"]] });
  // SumUp: o link é nosso e não expira (Pix/boleto/cartão são gerados na hora).
  if (aberta?.checkoutUrl && (assinatura.provedor === "sumup" || !aberta.venceEm || diasEntre(aberta.venceEm, hojeISO()) <= 8)) return { checkoutUrl: aberta.checkoutUrl };
  if (aberta) await aberta.update({ status: "expirada" });
  const plano = await Plano.findByPk(assinatura.planoId);
  const aluno = await Usuario.findByPk(assinatura.usuarioId);
  const nova = await criarCobranca(assinatura, plano, aluno, { renovacao: Boolean(assinatura.validoAte), venceEm: assinatura.validoAte && assinatura.validoAte > hojeISO() ? assinatura.validoAte : hojeISO() });
  return { checkoutUrl: nova.checkoutUrl };
};

// Abre/fecha as matrículas da assinatura conforme "validoAte".
const aplicarAcesso = async (assinatura, transaction) => {
  const { tolerancia } = await configCobranca();
  const fim = fimDoAcesso(assinatura, tolerancia);
  if (!fim) return;
  const plano = await Plano.findByPk(assinatura.planoId, { transaction });
  const mentoriaIds = await mentoriasDoPlano(plano, transaction);
  for (const mentoriaId of mentoriaIds) {
    const minha = await Matricula.findOne({ where: { usuarioId: assinatura.usuarioId, mentoriaId, assinaturaId: assinatura.id }, transaction });
    const existente = minha || (await Matricula.findOne({ where: { usuarioId: assinatura.usuarioId, mentoriaId }, order: [["id", "DESC"]], transaction }));
    // Matrícula vitalícia do sistema antigo continua como está.
    if (!minha && existente && existente.status === "ativa" && !existente.dataFim && !existente.assinaturaId) continue;
    // Matrícula de outra assinatura em vigor: não toma para si.
    if (!minha && existente?.assinaturaId && existente.assinaturaId !== assinatura.id
      && (await Assinatura.count({ where: { id: existente.assinaturaId, status: ["ativa", "atrasada"] }, transaction }))) continue;
    if (existente) {
      if (existente.status !== "ativa" || existente.dataFim !== fim || existente.assinaturaId !== assinatura.id) await existente.update({ status: "ativa", dataFim: fim, assinaturaId: assinatura.id }, { transaction });
    }
    else await Matricula.create({ usuarioId: assinatura.usuarioId, mentoriaId, status: "ativa", dataInicio: hojeISO(), dataFim: fim, origem: "assinatura", assinaturaId: assinatura.id }, { transaction });
  }
};

const notificar = (usuarioId, titulo, mensagem, transaction) => Notificacao.create({ usuarioId, tipo: "financeiro", titulo, mensagem, link: "/aluno/assinatura" }, { transaction });

// Pagamento confirmado: avança o período e reabre o acesso.
const confirmarPeriodo = async (assinatura, meses, transaction) => {
  const { tolerancia } = await configCobranca();
  const inicio = inicioDoNovoPeriodo(assinatura.validoAte, hojeISO(), tolerancia);
  const fim = somarMeses(inicio, meses);
  await assinatura.update({ validoAte: fim, status: assinatura.status === "cancelada" ? "cancelada" : "ativa" }, { transaction });
  await aplicarAcesso(assinatura, transaction);
  return { inicio, fim };
};

const sincronizarAssinatura = async (provedorId) => {
  const remota = await mp.consultarAssinatura(provedorId);
  const referencia = String(remota.external_reference || "");
  const assinatura = await Assinatura.findOne({ where: { [Op.or]: [{ provedorId }, ...(referencia.startsWith("assinatura-") ? [{ id: Number(referencia.slice(11)) || 0 }] : [])] } });
  if (!assinatura) return { ignorado: "assinatura desconhecida" };
  const { tolerancia } = await configCobranca();
  await sequelize.transaction(async (transaction) => {
    const anterior = assinatura.status;
    const mudancas = { provedorId, proximaCobranca: remota.next_payment_date ? new Date(remota.next_payment_date) : assinatura.proximaCobranca };
    if (remota.status === "authorized") {
      // Cartão aprovado: libera já; o período completo chega com o pagamento.
      if (!assinatura.validoAte) mudancas.validoAte = hojeISO();
      if (["pendente", "pausada"].includes(anterior)) mudancas.status = "ativa";
    } else if (remota.status === "cancelled") {
      Object.assign(mudancas, { status: assinatura.validoAte ? "cancelada" : "encerrada", renovacaoAutomatica: false, canceladaEm: assinatura.canceladaEm || new Date() });
    } else if (remota.status === "paused") {
      mudancas.status = "pausada";
    }
    await assinatura.update(mudancas, { transaction });
    if (assinatura.validoAte && !["pendente", "pausada"].includes(assinatura.status)) {
      const s = situacao(assinatura, hojeISO(), tolerancia);
      if (s !== assinatura.status) await assinatura.update({ status: s }, { transaction });
    }
    await aplicarAcesso(assinatura, transaction);
    if (anterior !== "cancelada" && assinatura.status === "cancelada") {
      await notificar(assinatura.usuarioId, "Assinatura cancelada", `Não haverá novas cobranças. Seu acesso continua até ${dataBR(assinatura.validoAte)}.`, transaction);
    }
  });
  return { assinaturaId: assinatura.id, status: assinatura.status };
};

// Registra o pagamento (idempotente) e diz se o status mudou.
const gravarPagamento = async (remoto, assinatura, transaction) => {
  const [pagamento, criado] = await Pagamento.findOrCreate({
    where: { provedorId: String(remoto.id) },
    defaults: { provedorId: String(remoto.id), usuarioId: assinatura.usuarioId, assinaturaId: assinatura.id, status: remoto.status, valorCentavos: 0 },
    transaction,
  });
  const anterior = criado ? null : pagamento.status;
  await pagamento.update({
    status: remoto.status,
    detalheStatus: remoto.status_detail || null,
    metodo: remoto.payment_type_id || remoto.payment_method_id || null,
    valorCentavos: Math.round(Number(remoto.transaction_amount || 0) * 100),
    pagoEm: remoto.date_approved ? new Date(remoto.date_approved) : pagamento.pagoEm,
  }, { transaction });
  return { pagamento, mudou: anterior !== remoto.status };
};

const ESTORNO = ["refunded", "charged_back"];

// Pagamento de uma cobrança (Checkout Pro do Mercado Pago ou SumUp).
// "remoto" no formato { id, status: approved|rejected|refunded|charged_back,
// transaction_amount, payment_type_id, date_approved }.
export const registrarPagamentoAvulso = async (remoto, cobrancaId) => {
  const base = await Cobranca.findByPk(cobrancaId, { attributes: ["id", "assinaturaId"] });
  if (!base) return { ignorado: "cobrança desconhecida" };
  let aviso = null;
  let usuarioId = null;
  const r = await sequelize.transaction(async (transaction) => {
    // Trava assinatura e cobrança: dois avisos ao mesmo tempo não creditam duas vezes.
    const assinatura = await Assinatura.findByPk(base.assinaturaId, { transaction, lock: transaction.LOCK.UPDATE });
    const cobranca = await Cobranca.findByPk(cobrancaId, { transaction, lock: transaction.LOCK.UPDATE });
    const plano = await Plano.findByPk(assinatura.planoId, { transaction });
    usuarioId = assinatura.usuarioId;
    const meses = assinatura.forma === "cartao_recorrente" ? plano.recorrenteFrequenciaMeses : plano.periodoMeses;
    const { pagamento, mudou } = await gravarPagamento(remoto, assinatura, transaction);
    if (!mudou) return { pagamentoId: pagamento.id, semMudanca: true };
    const pagoCentavos = Math.round(Number(remoto.transaction_amount || 0) * 100);
    if (remoto.status === "approved" && cobranca.status === "paga") {
      // Pagou de novo a mesma cobrança (ex.: Pix e boleto): fica marcado para devolver.
      await pagamento.update({ detalheStatus: "pago em duplicidade: devolver" }, { transaction });
      console.error(`[cobranca] pagamento duplicado na cobrança ${cobranca.id} (pagamento ${remoto.id})`);
      return { pagamentoId: pagamento.id, duplicado: true };
    }
    if (remoto.status === "approved" && pagoCentavos && pagoCentavos < cobranca.valorCentavos) {
      await pagamento.update({ detalheStatus: "valor menor que a cobrança" }, { transaction });
      console.error(`[cobranca] valor pago menor na cobrança ${cobranca.id}: ${pagoCentavos} < ${cobranca.valorCentavos}`);
      return { pagamentoId: pagamento.id, ignorado: "valor divergente" };
    }
    if (remoto.status === "approved") {
      const { inicio, fim } = await confirmarPeriodo(assinatura, meses, transaction);
      await cobranca.update({ status: "paga", pagaEm: new Date(), pagamentoId: String(remoto.id), periodoInicio: inicio, periodoFim: fim }, { transaction });
      // Outras cobranças abertas da mesma assinatura perdem o sentido.
      await Cobranca.update({ status: "cancelada" }, { where: { assinaturaId: assinatura.id, status: "pendente", id: { [Op.ne]: cobranca.id } }, transaction });
      await notificar(assinatura.usuarioId, "Pagamento confirmado", `Obrigado! Seu acesso está liberado até ${dataBR(fim)}.`, transaction);
      aviso = { tipo: "cobranca_confirmada", fim };
    } else if (ESTORNO.includes(remoto.status) && cobranca.status === "paga") {
      await cobranca.update({ status: "estornada" }, { transaction });
      await estornarPeriodo(assinatura, meses, transaction);
    } else if (remoto.status === "rejected") {
      await notificar(assinatura.usuarioId, "Pagamento recusado", "O pagamento não foi aprovado. Você pode tentar de novo com outra forma de pagamento.", transaction);
    }
    return { pagamentoId: pagamento.id, status: remoto.status };
  });
  if (aviso) await avisarCobranca(usuarioId, aviso.tipo, { fim: dataBR(aviso.fim), referencia: `confirmada:${cobrancaId}` }).catch(() => {});
  return r;
};

// Estorno/contestação: tira o período pago. Se o acesso já deveria ter acabado,
// fecha hoje, sem tolerância (estorno não é atraso).
const estornarPeriodo = async (assinatura, meses, transaction) => {
  if (!assinatura.validoAte) return;
  const { tolerancia } = await configCobranca();
  const hoje = hojeISO();
  const volta = somarMeses(assinatura.validoAte, -meses);
  await assinatura.update(volta >= hoje ? { validoAte: volta } : { validoAte: somarDias(hoje, -tolerancia - 1), status: "inadimplente" }, { transaction });
  await aplicarAcesso(assinatura, transaction);
};

// Pagamento de assinatura no cartão (cobrança recorrente do Mercado Pago).
const registrarPagamentoRecorrente = async (remoto, assinaturaProvedorId) => {
  const base = assinaturaProvedorId ? await Assinatura.findOne({ where: { provedorId: String(assinaturaProvedorId) }, attributes: ["id"] }) : null;
  if (!base) return { ignorado: "pagamento sem assinatura conhecida" };
  let aviso = null;
  let assinatura = null;
  const r = await sequelize.transaction(async (transaction) => {
    assinatura = await Assinatura.findByPk(base.id, { transaction, lock: transaction.LOCK.UPDATE });
    const plano = await Plano.findByPk(assinatura.planoId, { transaction });
    const { pagamento, mudou } = await gravarPagamento(remoto, assinatura, transaction);
    if (!mudou) return { pagamentoId: pagamento.id, semMudanca: true };
    if (remoto.status === "approved") {
      // Primeira cobrança: o "validoAte" provisório (dia da autorização) não conta.
      const anteriores = await Pagamento.count({ where: { assinaturaId: assinatura.id, status: "approved", id: { [Op.ne]: pagamento.id } }, transaction });
      if (!anteriores) await assinatura.update({ validoAte: null }, { transaction });
      const { fim } = await confirmarPeriodo(assinatura, plano?.recorrenteFrequenciaMeses || 1, transaction);
      await notificar(assinatura.usuarioId, "Pagamento aprovado", `Obrigado! Seu acesso está garantido até ${dataBR(fim)}.`, transaction);
      aviso = { tipo: "cobranca_confirmada", fim };
    } else if (ESTORNO.includes(remoto.status)) {
      await estornarPeriodo(assinatura, plano?.recorrenteFrequenciaMeses || 1, transaction);
    } else if (remoto.status === "rejected") {
      await notificar(assinatura.usuarioId, "Pagamento recusado", "Não conseguimos cobrar no seu cartão. O Mercado Pago vai tentar de novo; se puder, atualize o cartão.", transaction);
      aviso = { tipo: "cobranca_recusada" };
    }
    return { pagamentoId: pagamento.id, status: remoto.status };
  });
  if (aviso) await avisarCobranca(assinatura.usuarioId, aviso.tipo, { fim: aviso.fim ? dataBR(aviso.fim) : "", referencia: `${aviso.tipo}:${remoto.id}` }).catch(() => {});
  return r;
};

// Webhook do Mercado Pago. Assinatura validada, evento registrado uma vez só
// e o estado real buscado na API antes de qualquer mudança.
export const processarWebhook = async ({ query, corpo, cabecalhos }) => {
  const tipo = corpo?.type || query.type || query.topic;
  const dataId = corpo?.data?.id || query["data.id"] || query.id;
  const requestId = cabecalhos["x-request-id"];
  const validacao = await mp.validarWebhook({ assinatura: cabecalhos["x-signature"], requestId, dataId });
  if (!validacao.valido) throw erroHttp(401, `Webhook recusado: ${validacao.motivo}.`);
  if (!tipo || !dataId) return { ignorado: "evento sem tipo/id" };

  const eventoId = `${tipo}:${dataId}:${corpo?.action || ""}:${requestId || corpo?.id || ""}`;
  const [evento, criado] = await WebhookEvento.findOrCreate({
    where: { provedor: "mercadopago", eventoId },
    defaults: { provedor: "mercadopago", eventoId, tipo, recursoId: String(dataId), payload: corpo || {} },
  });
  if (!criado && evento.processadoEm) return { duplicado: true };

  try {
    let resultado;
    if (tipo === "subscription_preapproval" || tipo === "preapproval") {
      resultado = await sincronizarAssinatura(dataId);
    } else if (tipo === "subscription_authorized_payment") {
      const autorizado = await mp.consultarPagamentoAutorizado(dataId);
      resultado = autorizado.payment?.id
        ? await registrarPagamentoRecorrente(await mp.consultarPagamento(autorizado.payment.id), autorizado.preapproval_id)
        : { ignorado: "cobrança ainda sem pagamento" };
      if (autorizado.preapproval_id) await sincronizarAssinatura(autorizado.preapproval_id);
    } else if (tipo === "payment") {
      const pagamento = await mp.consultarPagamento(dataId);
      const ref = String(pagamento.external_reference || "");
      resultado = ref.startsWith("cobranca-")
        ? await registrarPagamentoAvulso(pagamento, Number(ref.slice(9)) || 0)
        : await registrarPagamentoRecorrente(pagamento, pagamento.metadata?.preapproval_id || pagamento.point_of_interaction?.transaction_data?.subscription_id);
    } else {
      resultado = { ignorado: `tipo ${tipo} não tratado` };
    }
    await evento.update({ processadoEm: new Date(), erro: null });
    return resultado;
  } catch (erro) {
    await evento.update({ erro: String(erro.message).slice(0, 2000) });
    throw erro;
  }
};

// ------------------------------------------------ rotina de cobrança
// Gera as renovações (Pix/boleto), marca atrasos e bloqueios e avisa o aluno
// por notificação e WhatsApp. Cada aviso sai uma vez por período.
let rodandoRotina = false;
export const rotinaCobranca = async () => {
  if (rodandoRotina) return { emAndamento: true };
  rodandoRotina = true;
  try {
    const { tolerancia, diasAviso } = await configCobranca();
    const hoje = hojeISO();
    const resumo = { renovacoes: 0, atrasadas: 0, bloqueadas: 0, encerradas: 0, erros: 0 };
    const lista = await Assinatura.findAll({ where: { status: ["ativa", "atrasada", "inadimplente", "cancelada"], validoAte: { [Op.ne]: null } } });
    for (const a of lista) {
      try {
        // Recarrega: um pagamento pode ter chegado enquanto a rotina andava.
        await a.reload();
        if (!a.validoAte || !["ativa", "atrasada", "inadimplente", "cancelada"].includes(a.status)) continue;
        const avisos = { ...(a.avisos || {}) };
        const novo = situacao(a, hoje, tolerancia);

        // Renovação de Pix/boleto: gera a cobrança alguns dias antes de vencer.
        if (a.forma === "avulso" && a.renovacaoAutomatica && ["ativa", "atrasada", "inadimplente"].includes(a.status) && diasEntre(hoje, a.validoAte) <= diasAviso) {
          const chave = `renovacao:${a.validoAte}`;
          if (!avisos[chave]) {
            try {
              const aberta = await Cobranca.findOne({ where: { assinaturaId: a.id, status: "pendente" } });
              const cobranca = aberta || (await criarCobranca(a, await Plano.findByPk(a.planoId), await Usuario.findByPk(a.usuarioId), { renovacao: true, venceEm: a.validoAte }));
              await notificar(a.usuarioId, "Sua renovação está pronta", `Seu acesso vai até ${dataBR(a.validoAte)}. Renove por ${reais(a.valorCentavos)} no Pix, boleto ou cartão.`);
              await avisarCobranca(a.usuarioId, "cobranca_renovacao", { fim: dataBR(a.validoAte), valor: reais(a.valorCentavos), link: cobranca.checkoutUrl, referencia: `${a.id}:${chave}` });
              avisos[chave] = hoje;
              resumo.renovacoes++;
            } catch (e) {
              resumo.erros++;
              console.error(`[cobranca] renovação da assinatura ${a.id}:`, e.message);
            }
          }
        }

        if (novo === "atrasada" && !avisos[`atraso:${a.validoAte}`]) {
          const limite = dataBR(somarDias(a.validoAte, tolerancia));
          const link = a.forma === "avulso" || a.provedor === "sumup" ? (await Cobranca.findOne({ where: { assinaturaId: a.id, status: "pendente" }, order: [["id", "DESC"]] }))?.checkoutUrl : null;
          await notificar(a.usuarioId, "Pagamento em atraso", `Seu acesso venceu em ${dataBR(a.validoAte)}. Pague até ${limite} para não ser bloqueado.`);
          await avisarCobranca(a.usuarioId, a.forma === "avulso" ? "cobranca_atraso" : "cobranca_atraso_cartao", { fim: dataBR(a.validoAte), limite, link, referencia: `${a.id}:atraso:${a.validoAte}` });
          avisos[`atraso:${a.validoAte}`] = hoje;
          resumo.atrasadas++;
        }
        if (novo === "inadimplente" && !avisos[`bloqueio:${a.validoAte}`]) {
          await notificar(a.usuarioId, "Acesso bloqueado", "Seu acesso foi pausado por falta de pagamento. Assim que o pagamento for confirmado, ele volta sozinho.");
          await avisarCobranca(a.usuarioId, "cobranca_bloqueio", { referencia: `${a.id}:bloqueio:${a.validoAte}` });
          avisos[`bloqueio:${a.validoAte}`] = hoje;
          resumo.bloqueadas++;
        }
        if (novo === "encerrada" && a.status !== "encerrada") resumo.encerradas++;
        if (novo !== a.status || JSON.stringify(avisos) !== JSON.stringify(a.avisos || {})) await a.update({ status: novo, avisos });
        // Reaplica o acesso (ex.: a tolerância ou o bloqueio mudaram nas configurações).
        await aplicarAcesso(a);
      } catch (e) {
        resumo.erros++;
        console.error(`[cobranca] assinatura ${a.id}:`, e.message);
      }
    }
    // Cobranças abertas muito antigas do Mercado Pago: o link de lá já expirou.
    await Cobranca.update({ status: "expirada" }, { where: { status: "pendente", provedor: "mercadopago", createdAt: { [Op.lt]: new Date(Date.now() - 20 * 86_400_000) } } });
    // SumUp: mensalidades no cartão salvo e conferência de pagamentos.
    const { rotinaSumup } = await import("./pagamentos/cobrancaSumup.js");
    Object.assign(resumo, await rotinaSumup());
    return resumo;
  } finally {
    rodandoRotina = false;
  }
};

export const iniciarRotinaCobranca = () => {
  const rodar = () => rotinaCobranca().catch((e) => console.error("[cobranca]", e.message));
  setTimeout(rodar, 2 * 60_000).unref();
  setInterval(rodar, 60 * 60_000).unref();
};

// ------------------------------------------------------- ações do aluno

export const cancelar = async (usuario, assinaturaId, { comoEquipe = false } = {}) => {
  const assinatura = await Assinatura.findOne({ where: { id: assinaturaId, ...(comoEquipe ? {} : { usuarioId: usuario.id }) } });
  if (!assinatura) throw erroHttp(404, "Assinatura não encontrada.");
  if (["cancelada", "encerrada"].includes(assinatura.status)) return assinatura;
  if (assinatura.provedor === "sumup" && assinatura.cartaoToken && assinatura.clienteProvedorId) {
    // Tira o cartão salvo da SumUp (melhor esforço); a recorrência é nossa.
    await sumup.removerCartao(assinatura.clienteProvedorId, assinatura.cartaoToken).catch((e) => console.error("[sumup] remover cartão:", e.message));
    await assinatura.update({ cartaoToken: null });
  }
  if (assinatura.provedor !== "sumup" && assinatura.forma === "cartao_recorrente" && assinatura.provedorId) {
    await mp.cancelarAssinatura(assinatura.provedorId);
    await sincronizarAssinatura(assinatura.provedorId);
    return assinatura.reload();
  }
  // Pix/boleto: só desliga a renovação; o período pago continua valendo.
  await sequelize.transaction(async (transaction) => {
    await Cobranca.update({ status: "cancelada" }, { where: { assinaturaId: assinatura.id, status: "pendente" }, transaction });
    await assinatura.update({ status: assinatura.validoAte ? "cancelada" : "encerrada", renovacaoAutomatica: false, canceladaEm: new Date() }, { transaction });
    await aplicarAcesso(assinatura, transaction);
  });
  return assinatura;
};

export const alterarPlano = async (usuario, assinaturaId, novoPlanoId) => {
  const assinatura = await Assinatura.findOne({ where: { id: assinaturaId, usuarioId: usuario.id, status: "ativa", forma: "cartao_recorrente" } });
  if (!assinatura) throw erroHttp(404, "Assinatura ativa no cartão não encontrada.");
  if (assinatura.provedor !== "mercadopago") throw erroHttp(409, "Para trocar de plano, fale com a equipe.");
  const plano = await Plano.findOne({ where: { id: novoPlanoId, ativo: true } });
  if (!plano?.recorrenteValorCentavos) throw erroHttp(404, "Plano sem cobrança no cartão.");
  const atual = await Plano.findByPk(assinatura.planoId);
  if (atual?.recorrenteFrequenciaMeses !== plano.recorrenteFrequenciaMeses) throw erroHttp(422, "Para mudar a periodicidade, cancele e assine o novo plano.");
  await mp.alterarValor(assinatura.provedorId, plano.recorrenteValorCentavos);
  await sequelize.transaction(async (transaction) => {
    await assinatura.update({ planoId: plano.id, valorCentavos: plano.recorrenteValorCentavos }, { transaction });
    await aplicarAcesso(assinatura, transaction);
  });
  return assinatura;
};

export const minhaAssinatura = async (usuarioId) => ({
  assinaturas: await Assinatura.findAll({
    where: { usuarioId },
    include: [
      { model: Plano, attributes: ["id", "nome", "periodoMeses", "frequenciaMeses", "recorrenteFrequenciaMeses"] },
      { model: Cobranca, where: { status: "pendente" }, required: false, attributes: ["id", "valorCentavos", "venceEm", "checkoutUrl", "renovacao"] },
    ],
    order: [["createdAt", "DESC"]],
    limit: 10,
  }),
  pagamentos: await Pagamento.findAll({ where: { usuarioId }, order: [["createdAt", "DESC"]], limit: 24 }),
});

export const listarAssinaturas = async (query) => {
  const pg = paginacao(query);
  const where = query.status ? { status: query.status } : {};
  return respostaPaginada(
    await Assinatura.findAndCountAll({ where, include: [{ model: Plano, attributes: ["id", "nome"] }, { model: Usuario, attributes: ["id", "nome", "email"] }], order: [["createdAt", "DESC"]], limit: pg.limit, offset: pg.offset }),
    pg,
  );
};

export const listarPagamentos = async (query) => {
  const pg = paginacao(query);
  const where = query.status ? { status: query.status } : {};
  return respostaPaginada(
    await Pagamento.findAndCountAll({ where, include: [{ model: Usuario, attributes: ["id", "nome", "email"] }], order: [["createdAt", "DESC"]], limit: pg.limit, offset: pg.offset }),
    pg,
  );
};

export const listarCobrancas = async (query) => {
  const pg = paginacao(query);
  const where = query.status ? { status: query.status } : {};
  return respostaPaginada(
    await Cobranca.findAndCountAll({ where, include: [{ model: Usuario, attributes: ["id", "nome", "email"] }], order: [["createdAt", "DESC"]], limit: pg.limit, offset: pg.offset }),
    pg,
  );
};
