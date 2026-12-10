import { env } from "../../config/env.js";
import { Configuracao } from "../../models/index.js";
import { cifrar, decifrar, mascarar } from "../../utils/cofre.js";
import { erroHttp } from "../../utils/http.js";

// Adaptador da SumUp (API de pagamentos online, autenticação por API key).
// Referência: https://developer.sumup.com/api
// - Cobrança = "checkout" (POST /v0.1/checkouts) e pagamento = PUT no checkout.
// - Cartão avulso: página da própria SumUp (hosted checkout, vale 30 min).
// - Pix e boleto: o checkout é processado pela API e devolve QR/boleto.
// - Recorrência: cartão salvo (token) e cobrado pelo nosso sistema.
// - Webhook: só traz o id do checkout, sem assinatura. Por isso o estado é
//   SEMPRE consultado na API antes de qualquer liberação.

const API = "https://api.sumup.com";
const CHAVE_CONFIG = "credenciais_sumup";

export const lerCredenciais = async () => {
  const linha = await Configuracao.findByPk(CHAVE_CONFIG);
  if (linha?.valor?.cifrado) {
    try {
      const c = decifrar(linha.valor.cifrado);
      return { ...c, apiKey: limparChave(c.apiKey), merchantCode: String(c.merchantCode || "").trim().toUpperCase() };
    } catch {
      console.error("[sumup] credencial ilegível (COFRE_CHAVE trocada?)");
    }
  }
  return { apiKey: env.sumup.apiKey, merchantCode: env.sumup.merchantCode };
};

// Tira espaços, aspas e um "Bearer " colado junto por engano.
const limparChave = (v) => String(v || "").trim().replace(/^["']|["']$/g, "").replace(/^Bearer\s+/i, "").trim();

export const salvarCredenciais = async ({ apiKey, merchantCode }, usuarioId) => {
  const atuais = await lerCredenciais();
  const chave = limparChave(apiKey);
  if (/^sup_pk_/i.test(chave)) throw erroHttp(422, "Essa é a chave PÚBLICA da SumUp (sup_pk_…). Cole a chave SECRETA, que começa com sup_sk_.");
  const novas = { apiKey: chave || atuais.apiKey, merchantCode: String(merchantCode || "").trim().toUpperCase() || atuais.merchantCode };
  if (!novas.apiKey || !novas.merchantCode) throw erroHttp(422, "Informe a API key e o merchant code da SumUp.");
  await Configuracao.upsert({ chave: CHAVE_CONFIG, valor: { cifrado: cifrar(novas) }, atualizadoPor: usuarioId });
  return statusCredenciais();
};

export const statusCredenciais = async () => {
  const c = await lerCredenciais();
  return { configurado: Boolean(c.apiKey && c.merchantCode), apiKey: mascarar(c.apiKey), merchantCode: c.merchantCode || "", teste: /test/i.test(c.apiKey || "") };
};

const chamar = async (metodo, caminho, corpo) => {
  const { apiKey } = await lerCredenciais();
  if (!apiKey) throw erroHttp(503, "Pagamentos ainda não configurados. Cadastre a SumUp em Financeiro › Integração.");
  const resposta = await fetch(`${API}${caminho}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(25_000),
  });
  const texto = await resposta.text();
  let dados;
  try { dados = texto ? JSON.parse(texto) : {}; } catch { dados = { bruto: texto.slice(0, 300) }; }
  if (!resposta.ok) {
    const motivo = dados?.message || dados?.error_message || dados?.error_code || (Array.isArray(dados) ? dados.map((e) => e.message).join("; ") : "");
    console.error(`[sumup] ${metodo} ${caminho} → ${resposta.status}`, motivo);
    const mensagem = resposta.status === 401
      ? "A SumUp não aceitou a chave de acesso (erro 401). A equipe precisa conferir a API key em Financeiro › Integração."
      : resposta.status === 403
        ? "A conta SumUp não tem permissão para esta operação (erro 403). Peça à SumUp para liberar pagamentos online pela API."
        : "A SumUp recusou a operação. Tente novamente em instantes.";
    const e = erroHttp(502, mensagem, { status: resposta.status, motivo });
    e.sumupStatus = resposta.status;
    throw e;
  }
  return { ...dados, _http: resposta.status };
};

// Pergunta à SumUp de quem é a chave e confere o merchant code.
export const testarConexao = async () => {
  const { apiKey, merchantCode } = await lerCredenciais();
  if (!apiKey) return { ok: false, motivo: "Nenhuma API key cadastrada." };
  if (/^sup_pk_/i.test(apiKey)) return { ok: false, motivo: "A chave cadastrada é a PÚBLICA (sup_pk_…). Cadastre a SECRETA (sup_sk_…)." };
  try {
    const eu = await chamar("GET", "/v0.1/me");
    const perfil = eu.merchant_profile || {};
    const codigoConta = perfil.merchant_code || null;
    return {
      ok: true,
      merchantCodeConta: codigoConta,
      merchantCodeCadastrado: merchantCode || null,
      confere: !codigoConta || !merchantCode || codigoConta.toUpperCase() === merchantCode.toUpperCase(),
      empresa: perfil.company_name || perfil.doing_business_as?.business_name || null,
      pais: perfil.country || null,
      teste: /test/i.test(apiKey),
    };
  } catch (e) {
    return { ok: false, status: e.sumupStatus || null, motivo: e.sumupStatus === 401 ? "A SumUp não reconheceu a chave (401). Gere uma nova chave SECRETA no painel da SumUp e cadastre de novo." : e.message };
  }
};

const reais = (centavos) => Math.round(centavos) / 100;

// Cria um checkout. "hosted" devolve hosted_checkout_url (página da SumUp, só cartão).
export const criarCheckout = async ({ referencia, valorCentavos, descricao, retornoWebhook, redirecionar, hosted = false, clienteId, proposito }) => {
  const { merchantCode } = await lerCredenciais();
  return chamar("POST", "/v0.1/checkouts", {
    checkout_reference: referencia.slice(0, 64),
    amount: reais(valorCentavos),
    currency: "BRL",
    merchant_code: merchantCode,
    description: descricao?.slice(0, 250),
    ...(retornoWebhook ? { return_url: retornoWebhook } : {}),
    ...(redirecionar ? { redirect_url: redirecionar } : {}),
    ...(clienteId ? { customer_id: clienteId } : {}),
    ...(proposito ? { purpose: proposito } : {}),
    ...(hosted ? { hosted_checkout: { enabled: true } } : {}),
  });
};

export const consultarCheckout = (id) => chamar("GET", `/v0.1/checkouts/${encodeURIComponent(id)}`);
export const processarCheckout = (id, corpo) => chamar("PUT", `/v0.1/checkouts/${encodeURIComponent(id)}`, corpo);

const dadosPessoais = (p) => {
  const partes = String(p.nome || "").trim().split(/\s+/);
  return {
    first_name: partes[0],
    last_name: partes.slice(1).join(" ") || partes[0],
    email: p.email,
    ...(p.telefone ? { phone: p.telefone } : {}),
    ...(p.cpf ? { tax_id: p.cpf } : {}),
    ...(p.endereco ? { address: { country: "BR", city: p.endereco.cidade, state: p.endereco.uf, line_1: p.endereco.logradouro, ...(p.endereco.complemento ? { line_2: p.endereco.complemento } : {}), postal_code: p.endereco.cep } } : {}),
  };
};

// Procura o artefato pelo nome em qualquer lugar da resposta (o formato do
// Pix/boleto varia entre versões da API).
const acharArtefatos = (obj) => {
  const lista = [];
  const visitar = (o) => {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o.artefacts)) lista.push(...o.artefacts);
    for (const v of Object.values(o)) if (v && typeof v === "object") visitar(v);
  };
  visitar(obj);
  return lista;
};

export const processarPix = async (checkoutId, pessoa) => {
  const r = await processarCheckout(checkoutId, { payment_type: "pix", personal_details: dadosPessoais(pessoa) });
  const art = acharArtefatos(r);
  const codigo = art.find((a) => a.name === "code");
  const qr = art.find((a) => a.name === "barcode");
  return { copiaECola: codigo?.content || null, qrUrl: qr?.location || null, bruto: r };
};

export const processarBoleto = async (checkoutId, pessoa) => {
  const r = await processarCheckout(checkoutId, { payment_type: "boleto", personal_details: dadosPessoais(pessoa) });
  const b = r.boleto || {};
  const art = acharArtefatos(r);
  return {
    url: b.url || art.find((a) => a.name === "invoice")?.location || null,
    linhaDigitavel: b.barcode || art.find((a) => a.name === "code")?.content || null,
    validoAte: b.valid_until || null,
  };
};

// Cliente (necessário para guardar o cartão).
export const garantirCliente = async (clienteId, pessoa) => {
  try {
    await chamar("POST", "/v0.1/customers", { customer_id: clienteId, personal_details: dadosPessoais(pessoa) });
  } catch (e) {
    if (e.sumupStatus !== 409) throw e; // já existe
  }
  return clienteId;
};

export const listarCartoes = (clienteId) => chamar("GET", `/v0.1/customers/${encodeURIComponent(clienteId)}/payment-instruments`);
export const removerCartao = (clienteId, token) => chamar("DELETE", `/v0.1/customers/${encodeURIComponent(clienteId)}/payment-instruments/${encodeURIComponent(token)}`);

// Cobrança sem o aluno presente, com o cartão salvo (recorrência).
export const cobrarCartaoSalvo = async ({ referencia, valorCentavos, descricao, clienteId, token, retornoWebhook }) => {
  const checkout = await criarCheckout({ referencia, valorCentavos, descricao, clienteId, retornoWebhook });
  const r = await processarCheckout(checkout.id, { payment_type: "card", token, customer_id: clienteId, credentials_on_file: { initiator: "merchant", usage: "recurring" } });
  return { checkoutId: checkout.id, resposta: r };
};

// Resumo do checkout para o nosso sistema.
export const resumoCheckout = (c) => {
  const transacoes = Array.isArray(c.transactions) ? c.transactions : [];
  const paga = transacoes.find((t) => t.status === "SUCCESSFUL") || transacoes[0];
  const metodo = paga?.entry_mode || paga?.payment_type || null;
  return {
    id: c.id,
    referencia: c.checkout_reference || "",
    status: c.status, // PENDING | PAID | FAILED | EXPIRED
    transacaoId: paga?.id || c.transaction_id || null,
    transacaoStatus: paga?.status || null, // SUCCESSFUL | FAILED | REFUNDED | CANCELLED | PENDING
    valorCentavos: Math.round(Number(paga?.amount ?? c.amount ?? 0) * 100),
    metodo: metodo ? String(metodo).toLowerCase() : null,
    token: c.payment_instrument?.token || null,
  };
};
