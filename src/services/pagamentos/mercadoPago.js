import crypto from "crypto";
import { env } from "../../config/env.js";
import { Configuracao } from "../../models/index.js";
import { cifrar, decifrar, mascarar } from "../../utils/cofre.js";
import { erroHttp } from "../../utils/http.js";

// Adaptador do Mercado Pago (assinaturas = API "preapproval").
// Interface usada pelo financeiroService: criarAssinatura, consultarAssinatura,
// cancelarAssinatura, alterarValor, consultarPagamento, consultarPagamentoAutorizado,
// validarWebhook. Para trocar de provedor, basta outro módulo com a mesma interface.

const API = "https://api.mercadopago.com";
const CHAVE_CONFIG = "credenciais_mercadopago";

export const lerCredenciais = async () => {
  const linha = await Configuracao.findByPk(CHAVE_CONFIG);
  if (linha?.valor?.cifrado) {
    try {
      return decifrar(linha.valor.cifrado);
    } catch {
      console.error("[mercadopago] credencial ilegível (COFRE_CHAVE trocada?)");
    }
  }
  return { accessToken: env.mercadoPago.accessToken, webhookSecret: env.mercadoPago.webhookSecret };
};

export const salvarCredenciais = async ({ accessToken, webhookSecret }, usuarioId) => {
  const atuais = await lerCredenciais();
  const novas = { accessToken: accessToken?.trim() || atuais.accessToken, webhookSecret: webhookSecret?.trim() || atuais.webhookSecret };
  if (!novas.accessToken) throw erroHttp(422, "Informe o Access Token de produção do Mercado Pago.");
  await Configuracao.upsert({ chave: CHAVE_CONFIG, valor: { cifrado: cifrar(novas) }, atualizadoPor: usuarioId });
  return statusCredenciais();
};

export const statusCredenciais = async () => {
  const c = await lerCredenciais();
  return {
    configurado: Boolean(c.accessToken),
    accessToken: mascarar(c.accessToken),
    webhookSecretConfigurado: Boolean(c.webhookSecret),
    ambiente: c.accessToken?.startsWith("TEST-") ? "teste" : c.accessToken ? "producao" : null,
  };
};

const chamar = async (metodo, caminho, corpo, { idempotencia } = {}) => {
  const { accessToken } = await lerCredenciais();
  if (!accessToken) throw erroHttp(503, "O banco das vendas está como Mercado Pago, mas ele não foi configurado. Em Financeiro › Integração, escolha a SumUp como banco das vendas ou cadastre o Mercado Pago.");
  const resposta = await fetch(`${API}${caminho}`, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...(idempotencia ? { "X-Idempotency-Key": idempotencia } : {}),
    },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const texto = await resposta.text();
  let dados;
  try { dados = texto ? JSON.parse(texto) : {}; } catch { dados = { bruto: texto }; }
  if (!resposta.ok) {
    console.error(`[mercadopago] ${metodo} ${caminho} → ${resposta.status}`, dados?.message || dados?.error);
    throw erroHttp(502, "O Mercado Pago recusou a operação. Tente novamente em instantes.", { status: resposta.status, motivo: dados?.message });
  }
  return dados;
};

export const criarAssinatura = ({ referencia, email, motivo, valorCentavos, frequenciaMeses, urlRetorno }) =>
  chamar("POST", "/preapproval", {
    reason: motivo.slice(0, 120),
    external_reference: referencia,
    payer_email: email,
    back_url: urlRetorno,
    status: "pending",
    auto_recurring: { frequency: frequenciaMeses, frequency_type: "months", transaction_amount: valorCentavos / 100, currency_id: "BRL" },
  }, { idempotencia: `assinatura-${referencia}` });

// Checkout Pro (pagamento único): Pix, boleto e cartão, conforme o plano.
// Sem notification_url: as notificações chegam pelo webhook cadastrado no
// painel do Mercado Pago (evento Pagamentos), que vem assinado.
export const criarPreferencia = ({ referencia, titulo, valorCentavos, pagador, metodos, parcelasMax, urlRetorno, expiraEm }) => {
  const excluidos = [];
  if (!metodos.pix) excluidos.push({ id: "bank_transfer" });
  if (!metodos.boleto) excluidos.push({ id: "ticket" });
  if (!metodos.cartao) excluidos.push({ id: "credit_card" }, { id: "debit_card" }, { id: "prepaid_card" });
  excluidos.push({ id: "atm" });
  const cpf = String(pagador.cpf || "").replace(/\D/g, "");
  return chamar("POST", "/checkout/preferences", {
    items: [{ id: referencia, title: titulo.slice(0, 250), quantity: 1, unit_price: valorCentavos / 100, currency_id: "BRL" }],
    payer: {
      email: pagador.email,
      name: pagador.nome,
      ...(cpf.length === 11 ? { identification: { type: "CPF", number: cpf } } : {}),
    },
    external_reference: referencia,
    payment_methods: { excluded_payment_types: excluidos, installments: Math.max(1, parcelasMax || 1) },
    back_urls: { success: urlRetorno, pending: urlRetorno, failure: urlRetorno },
    auto_return: "approved",
    statement_descriptor: "MENTORIA APROVA",
    expires: true,
    expiration_date_to: expiraEm.toISOString(),
    date_of_expiration: expiraEm.toISOString(),
  }, { idempotencia: `preferencia-${referencia}` });
};

export const consultarAssinatura = (id) => chamar("GET", `/preapproval/${encodeURIComponent(id)}`);
export const cancelarAssinatura = (id) => chamar("PUT", `/preapproval/${encodeURIComponent(id)}`, { status: "cancelled" });
export const alterarValor = (id, valorCentavos) => chamar("PUT", `/preapproval/${encodeURIComponent(id)}`, { auto_recurring: { transaction_amount: valorCentavos / 100, currency_id: "BRL" } });
export const consultarPagamento = (id) => chamar("GET", `/v1/payments/${encodeURIComponent(id)}`);
export const consultarPagamentoAutorizado = (id) => chamar("GET", `/authorized_payments/${encodeURIComponent(id)}`);

// Assinatura do webhook (cabeçalho x-signature "ts=...,v1=..."):
// HMAC-SHA256(secret, "id:<data.id>;request-id:<x-request-id>;ts:<ts>;").
export const validarWebhook = async ({ assinatura, requestId, dataId }) => {
  const { webhookSecret } = await lerCredenciais();
  if (!webhookSecret) return { valido: false, motivo: "segredo do webhook não configurado" };
  const partes = Object.fromEntries(String(assinatura || "").split(",").map((p) => p.trim().split("=")));
  if (!partes.ts || !partes.v1) return { valido: false, motivo: "cabeçalho x-signature ausente" };
  // Evita replay: aceita só eventos assinados nos últimos 10 minutos.
  const ts = Number(partes.ts);
  const tsMs = ts > 1e12 ? ts : ts * 1000;
  if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 10 * 60_000) return { valido: false, motivo: "evento fora da janela de tempo" };
  const id = /^[a-z0-9]+$/i.test(String(dataId || "")) ? String(dataId).toLowerCase() : String(dataId || "");
  let manifesto = "";
  if (id) manifesto += `id:${id};`;
  if (requestId) manifesto += `request-id:${requestId};`;
  manifesto += `ts:${partes.ts};`;
  const esperado = crypto.createHmac("sha256", webhookSecret).update(manifesto).digest("hex");
  const a = Buffer.from(esperado);
  const b = Buffer.from(String(partes.v1));
  return { valido: a.length === b.length && crypto.timingSafeEqual(a, b), motivo: "assinatura não confere" };
};

// Status do preapproval → status da assinatura na plataforma.
export const STATUS_ASSINATURA = { pending: "pendente", authorized: "ativa", paused: "pausada", cancelled: "cancelada" };
