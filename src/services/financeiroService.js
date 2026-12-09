import { Op } from "sequelize";
import { sequelize } from "../database/connection.js";
import { Plano, Cupom, Assinatura, Pagamento, WebhookEvento, Matricula, Mentoria, Usuario, Notificacao } from "../models/index.js";
import * as mp from "./pagamentos/mercadoPago.js";
import { erroHttp, paginacao, respostaPaginada } from "../utils/http.js";
import { env } from "../config/env.js";
import { hojeISO } from "./progressaoService.js";

// Planos, cupons, assinaturas e pagamentos. A liberação de acesso acontece
// SOMENTE a partir do estado consultado na API do Mercado Pago (via webhook ou
// conciliação), nunca pelo retorno do navegador.


// ------------------------------------------------------------------- planos

const validarPlano = (dados) => {
  const valor = Number(dados.valorCentavos);
  if (!String(dados.nome || "").trim()) throw erroHttp(422, "Informe o nome do plano.");
  if (!Number.isInteger(valor) || valor < 100) throw erroHttp(422, "Valor inválido (mínimo R$ 1,00).");
  const freq = Number(dados.frequenciaMeses || 1);
  if (![1, 2, 3, 6, 12].includes(freq)) throw erroHttp(422, "Frequência deve ser 1, 2, 3, 6 ou 12 meses.");
  return {
    nome: String(dados.nome).trim().slice(0, 120),
    descricao: dados.descricao ? String(dados.descricao).slice(0, 2000) : null,
    valorCentavos: valor,
    frequenciaMeses: freq,
    mentoriaIds: [].concat(dados.mentoriaIds || []).map(Number).filter(Boolean),
    beneficios: [].concat(dados.beneficios || []).map(String).filter(Boolean).slice(0, 12),
    ativo: dados.ativo !== false,
    ordem: Number(dados.ordem) || 0,
  };
};

export const planos = {
  listar: (apenasAtivos) => Plano.findAll({ where: apenasAtivos ? { ativo: true } : {}, order: [["ordem", "ASC"], ["valorCentavos", "ASC"]] }),
  criar: (dados) => Plano.create(validarPlano(dados)),
  atualizar: async (id, dados) => {
    const plano = await Plano.findByPk(id);
    if (!plano) throw erroHttp(404, "Plano não encontrado.");
    // Valor novo vale para novas assinaturas; as atuais mudam só por "alterar plano".
    return plano.update(validarPlano({ ...plano.get({ plain: true }), ...dados }));
  },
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
  if (!cupom || (cupom.validoAte && cupom.validoAte < new Date()) || (cupom.usosMaximos && cupom.usos >= cupom.usosMaximos)) {
    throw erroHttp(422, "Cupom inválido ou expirado.");
  }
  const desconto = cupom.tipo === "percentual" ? Math.round((valorCentavos * cupom.valor) / 100) : cupom.valor;
  return { valor: Math.max(100, valorCentavos - desconto), cupom };
};

export const simular = async (planoId, codigoCupom) => {
  const plano = await Plano.findOne({ where: { id: planoId, ativo: true } });
  if (!plano) throw erroHttp(404, "Plano não encontrado.");
  const { valor, cupom } = await aplicarCupom(codigoCupom, plano.valorCentavos);
  return { plano, valorOriginalCentavos: plano.valorCentavos, valorCentavos: valor, cupom: cupom?.codigo || null };
};

// ------------------------------------------------------------- assinaturas

export const assinar = async (usuario, { planoId, cupom: codigoCupom }) => {
  const { plano, valorCentavos, cupom } = await simular(planoId, codigoCupom);
  const pendente = await Assinatura.findOne({ where: { usuarioId: usuario.id, planoId, status: "pendente", checkoutUrl: { [Op.ne]: null }, createdAt: { [Op.gte]: new Date(Date.now() - 24 * 3600_000) } } });
  if (pendente && pendente.valorCentavos === valorCentavos) return { assinaturaId: pendente.id, checkoutUrl: pendente.checkoutUrl };
  if (await Assinatura.findOne({ where: { usuarioId: usuario.id, status: "ativa" } })) throw erroHttp(409, "Você já tem uma assinatura ativa. Use \"Alterar plano\".");

  const assinatura = await Assinatura.create({ usuarioId: usuario.id, planoId, valorCentavos, cupomId: cupom?.id || null, status: "pendente", provedor: "mercadopago" });
  const front = env.frontendUrls[0] || "";
  const criada = await mp.criarAssinatura({
    referencia: `assinatura-${assinatura.id}`,
    email: usuario.email,
    motivo: `Mentoria Aprova - ${plano.nome}`,
    valorCentavos,
    frequenciaMeses: plano.frequenciaMeses,
    urlRetorno: `${front}/aluno/assinatura?retorno=1`,
  });
  await assinatura.update({ provedorId: criada.id, checkoutUrl: criada.init_point });
  if (cupom) await cupom.increment("usos");
  return { assinaturaId: assinatura.id, checkoutUrl: criada.init_point };
};

// Libera/encerra as matrículas ligadas à assinatura conforme o status.
const aplicarAcesso = async (assinatura, transaction) => {
  const plano = await Plano.findByPk(assinatura.planoId, { transaction });
  const mentoriaIds = plano?.mentoriaIds?.length
    ? plano.mentoriaIds
    : (await Mentoria.findAll({ where: { status: "ativa" }, attributes: ["id"], raw: true, transaction })).map((m) => m.id);
  if (assinatura.status === "ativa") {
    for (const mentoriaId of mentoriaIds) {
      const existente = await Matricula.findOne({ where: { usuarioId: assinatura.usuarioId, mentoriaId }, order: [["id", "DESC"]], transaction });
      if (existente) {
        if (existente.status !== "ativa" || existente.assinaturaId !== assinatura.id) await existente.update({ status: "ativa", dataFim: null, assinaturaId: assinatura.id }, { transaction });
      } else {
        await Matricula.create({ usuarioId: assinatura.usuarioId, mentoriaId, status: "ativa", dataInicio: hojeISO(), origem: "assinatura", assinaturaId: assinatura.id }, { transaction });
      }
    }
  } else if (["cancelada", "pausada", "inadimplente"].includes(assinatura.status)) {
    // Cancelada: acesso até o fim do período já pago. Pausada/inadimplente: suspende.
    const ate = assinatura.status === "cancelada" && assinatura.proximaCobranca && assinatura.proximaCobranca > new Date() ? new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Fortaleza" }).format(assinatura.proximaCobranca) : hojeISO();
    await Matricula.update(
      assinatura.status === "cancelada" ? { dataFim: ate } : { status: "pausada" },
      { where: { assinaturaId: assinatura.id, status: "ativa" }, transaction },
    );
  }
};

const notificar = (usuarioId, titulo, mensagem, transaction) => Notificacao.create({ usuarioId, tipo: "financeiro", titulo, mensagem, link: "/aluno/assinatura" }, { transaction });

const sincronizarAssinatura = async (provedorId) => {
  const remota = await mp.consultarAssinatura(provedorId);
  const referencia = String(remota.external_reference || "");
  const assinatura = await Assinatura.findOne({ where: { [Op.or]: [{ provedorId }, ...(referencia.startsWith("assinatura-") ? [{ id: Number(referencia.slice(11)) }] : [])] } });
  if (!assinatura) return { ignorado: "assinatura desconhecida" };
  const novoStatus = mp.STATUS_ASSINATURA[remota.status] || assinatura.status;
  await sequelize.transaction(async (transaction) => {
    const anterior = assinatura.status;
    await assinatura.update({
      provedorId,
      status: anterior === "inadimplente" && novoStatus === "ativa" ? "inadimplente" : novoStatus,
      proximaCobranca: remota.next_payment_date ? new Date(remota.next_payment_date) : assinatura.proximaCobranca,
      canceladaEm: novoStatus === "cancelada" ? assinatura.canceladaEm || new Date() : null,
    }, { transaction });
    await aplicarAcesso(assinatura, transaction);
    if (anterior !== assinatura.status && assinatura.status === "cancelada") await notificar(assinatura.usuarioId, "Assinatura cancelada", "Seu acesso continua até o fim do período já pago.", transaction);
  });
  return { assinaturaId: assinatura.id, status: assinatura.status };
};

const registrarPagamento = async (pagamentoRemoto, assinaturaProvedorId) => {
  const assinatura = assinaturaProvedorId ? await Assinatura.findOne({ where: { provedorId: String(assinaturaProvedorId) } }) : null;
  const usuarioId = assinatura?.usuarioId;
  if (!usuarioId) return { ignorado: "pagamento sem assinatura conhecida" };
  return sequelize.transaction(async (transaction) => {
    const [pagamento, criado] = await Pagamento.findOrCreate({
      where: { provedorId: String(pagamentoRemoto.id) },
      defaults: { provedorId: String(pagamentoRemoto.id), usuarioId, assinaturaId: assinatura.id, status: pagamentoRemoto.status, valorCentavos: 0 },
      transaction,
    });
    const anterior = criado ? null : pagamento.status;
    await pagamento.update({
      status: pagamentoRemoto.status,
      detalheStatus: pagamentoRemoto.status_detail || null,
      metodo: pagamentoRemoto.payment_type_id || pagamentoRemoto.payment_method_id || null,
      valorCentavos: Math.round(Number(pagamentoRemoto.transaction_amount || 0) * 100),
      pagoEm: pagamentoRemoto.date_approved ? new Date(pagamentoRemoto.date_approved) : pagamento.pagoEm,
    }, { transaction });
    if (anterior === pagamento.status) return { pagamentoId: pagamento.id, semMudanca: true };
    if (pagamento.status === "approved") {
      if (assinatura.status !== "ativa") {
        await assinatura.update({ status: "ativa" }, { transaction });
        await aplicarAcesso(assinatura, transaction);
      }
      await notificar(usuarioId, "Pagamento aprovado", "Obrigado! Seu acesso está liberado.", transaction);
    } else if (pagamento.status === "rejected") {
      await notificar(usuarioId, "Pagamento recusado", "Não conseguimos cobrar sua assinatura. Atualize o cartão para não perder o acesso.", transaction);
    }
    return { pagamentoId: pagamento.id, status: pagamento.status };
  });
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
        ? await registrarPagamento({ ...(await mp.consultarPagamento(autorizado.payment.id)) }, autorizado.preapproval_id)
        : { ignorado: "cobrança ainda sem pagamento" };
      if (autorizado.preapproval_id) await sincronizarAssinatura(autorizado.preapproval_id);
    } else if (tipo === "payment") {
      const pagamento = await mp.consultarPagamento(dataId);
      resultado = await registrarPagamento(pagamento, pagamento.metadata?.preapproval_id || pagamento.point_of_interaction?.transaction_data?.subscription_id);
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

export const cancelar = async (usuario, assinaturaId) => {
  const assinatura = await Assinatura.findOne({ where: { id: assinaturaId, ...(usuario.papel === "ALUNO" ? { usuarioId: usuario.id } : {}) } });
  if (!assinatura) throw erroHttp(404, "Assinatura não encontrada.");
  if (assinatura.status === "cancelada") return assinatura;
  if (assinatura.provedorId) await mp.cancelarAssinatura(assinatura.provedorId);
  // O status definitivo chega pelo webhook; consultamos já para refletir na tela.
  if (assinatura.provedorId) await sincronizarAssinatura(assinatura.provedorId);
  else await assinatura.update({ status: "cancelada", canceladaEm: new Date() });
  return assinatura.reload();
};

export const alterarPlano = async (usuario, assinaturaId, novoPlanoId) => {
  const assinatura = await Assinatura.findOne({ where: { id: assinaturaId, usuarioId: usuario.id, status: "ativa" } });
  if (!assinatura) throw erroHttp(404, "Assinatura ativa não encontrada.");
  const plano = await Plano.findOne({ where: { id: novoPlanoId, ativo: true } });
  if (!plano) throw erroHttp(404, "Plano não encontrado.");
  const atual = await Plano.findByPk(assinatura.planoId);
  if (atual?.frequenciaMeses !== plano.frequenciaMeses) throw erroHttp(422, "Para mudar a periodicidade, cancele e assine o novo plano.");
  await mp.alterarValor(assinatura.provedorId, plano.valorCentavos);
  await sequelize.transaction(async (transaction) => {
    await assinatura.update({ planoId: plano.id, valorCentavos: plano.valorCentavos }, { transaction });
    await aplicarAcesso(assinatura, transaction);
  });
  return assinatura;
};

export const minhaAssinatura = async (usuarioId) => ({
  assinaturas: await Assinatura.findAll({ where: { usuarioId }, include: [{ model: Plano, attributes: ["id", "nome", "frequenciaMeses"] }], order: [["createdAt", "DESC"]], limit: 10 }),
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
