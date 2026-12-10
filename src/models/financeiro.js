import { DataTypes } from "sequelize";
import { sequelize } from "../database/connection.js";

const id = { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true };

// Valores sempre em centavos (inteiros) e sempre vindos do banco: nada de
// preço fixo no código.
export const Plano = sequelize.define(
  "Plano",
  {
    id,
    nome: { type: DataTypes.STRING(120), allowNull: false },
    descricao: DataTypes.TEXT,
    valorCentavos: { type: DataTypes.INTEGER, allowNull: false },
    frequenciaMeses: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    // Mentorias liberadas pela assinatura; vazio = todas as ativas.
    mentoriaIds: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    // Formas de pagamento do plano:
    // - avulso: Checkout Pro (Pix, boleto, cartão), libera "periodoMeses" de
    //   acesso por pagamento; a renovação é gerada pelo sistema perto do fim.
    // - recorrente no cartão: assinatura do Mercado Pago (cobra sozinho a
    //   cada recorrenteFrequenciaMeses). Ex.: anual "12x de R$ 97,90".
    periodoMeses: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    aceitaPix: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    aceitaBoleto: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    aceitaCartaoAvulso: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    parcelasMax: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    recorrenteValorCentavos: DataTypes.INTEGER,
    recorrenteFrequenciaMeses: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    renovacaoAutomatica: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    beneficios: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    ativo: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    ordem: { type: DataTypes.INTEGER, defaultValue: 0 },
  },
  { tableName: "planos" },
);

export const Cupom = sequelize.define(
  "Cupom",
  {
    id,
    codigo: { type: DataTypes.STRING(40), allowNull: false, unique: true, set(v) { this.setDataValue("codigo", String(v || "").trim().toUpperCase()); } },
    tipo: { type: DataTypes.ENUM("percentual", "fixo"), allowNull: false },
    valor: { type: DataTypes.INTEGER, allowNull: false },
    validoAte: DataTypes.DATE,
    usosMaximos: DataTypes.INTEGER,
    usos: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    ativo: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  },
  { tableName: "cupons" },
);

// status: pendente | ativa | atrasada (venceu, dentro da tolerância) |
// inadimplente (bloqueada) | cancelada (sem renovação; acesso até validoAte) |
// encerrada | pausada
export const Assinatura = sequelize.define(
  "Assinatura",
  {
    id,
    usuarioId: { type: DataTypes.INTEGER, allowNull: false },
    planoId: { type: DataTypes.INTEGER, allowNull: false },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "pendente" },
    provedor: { type: DataTypes.STRING(30), allowNull: false, defaultValue: "mercadopago" },
    provedorId: { type: DataTypes.STRING(120), unique: true },
    checkoutUrl: DataTypes.STRING(500),
    valorCentavos: { type: DataTypes.INTEGER, allowNull: false },
    cupomId: DataTypes.INTEGER,
    proximaCobranca: DataTypes.DATE,
    canceladaEm: DataTypes.DATE,
    // cartao_recorrente | avulso
    forma: { type: DataTypes.STRING(30), allowNull: false, defaultValue: "cartao_recorrente" },
    // Último dia de acesso já pago. A matrícula vale até aqui + tolerância.
    validoAte: DataTypes.DATEONLY,
    renovacaoAutomatica: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    criadaPor: DataTypes.INTEGER,
    // Avisos de cobrança já enviados ("atraso:2027-01-10" → data), para não repetir.
    avisos: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    // SumUp (cartão recorrente): cliente e cartão salvo, cobrado pelo nosso sistema.
    clienteProvedorId: DataTypes.STRING(80),
    cartaoToken: DataTypes.STRING(200),
    ultimaTentativaCartao: DataTypes.DATEONLY,
  },
  { tableName: "assinaturas", indexes: [{ fields: ["usuario_id"] }, { fields: ["status"] }] },
);

export const Pagamento = sequelize.define(
  "Pagamento",
  {
    id,
    assinaturaId: DataTypes.INTEGER,
    usuarioId: { type: DataTypes.INTEGER, allowNull: false },
    provedor: { type: DataTypes.STRING(30), allowNull: false, defaultValue: "mercadopago" },
    provedorId: { type: DataTypes.STRING(120), allowNull: false, unique: true },
    status: { type: DataTypes.STRING(30), allowNull: false },
    metodo: DataTypes.STRING(40),
    valorCentavos: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    pagoEm: DataTypes.DATE,
    detalheStatus: DataTypes.STRING(120),
  },
  { tableName: "pagamentos", indexes: [{ fields: ["usuario_id"] }, { fields: ["status"] }, { fields: ["pago_em"] }] },
);

// Cobrança avulsa (Checkout Pro): primeira compra, renovação ou mensalidade
// no Pix/boleto. Cada uma cobre um período de acesso.
// status: pendente | paga | expirada | cancelada | estornada
export const Cobranca = sequelize.define(
  "Cobranca",
  {
    id,
    assinaturaId: { type: DataTypes.INTEGER, allowNull: false },
    usuarioId: { type: DataTypes.INTEGER, allowNull: false },
    valorCentavos: { type: DataTypes.INTEGER, allowNull: false },
    descricao: DataTypes.STRING(200),
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "pendente" },
    preferenciaId: DataTypes.STRING(120),
    checkoutUrl: DataTypes.STRING(500),
    pagamentoId: DataTypes.STRING(120),
    venceEm: DataTypes.DATEONLY,
    pagaEm: DataTypes.DATE,
    // Período liberado quando paga (preenchido no pagamento).
    periodoInicio: DataTypes.DATEONLY,
    periodoFim: DataTypes.DATEONLY,
    renovacao: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // SumUp: link público /pagar/:codigo, tentativas (um checkout por tentativa),
    // Pix/boleto gerados e se esta cobrança guarda o cartão (recorrência).
    codigo: { type: DataTypes.STRING(40), unique: true },
    provedor: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "mercadopago" },
    tentativas: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    pix: DataTypes.JSONB,
    boleto: DataTypes.JSONB,
    salvarCartao: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { tableName: "cobrancas", indexes: [{ fields: ["assinatura_id", "status"] }, { fields: ["usuario_id"] }, { fields: ["status", "vence_em"] }] },
);

// Todo webhook recebido fica aqui; o par (provedor, eventoId) é único, então
// o mesmo evento repetido pelo provedor é processado uma vez só.
export const WebhookEvento = sequelize.define(
  "WebhookEvento",
  {
    id,
    provedor: { type: DataTypes.STRING(30), allowNull: false },
    eventoId: { type: DataTypes.STRING(160), allowNull: false },
    tipo: DataTypes.STRING(80),
    recursoId: DataTypes.STRING(120),
    payload: { type: DataTypes.JSONB, defaultValue: {} },
    processadoEm: DataTypes.DATE,
    erro: DataTypes.TEXT,
  },
  { tableName: "webhook_eventos", indexes: [{ unique: true, fields: ["provedor", "evento_id"] }] },
);
