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

// status: pendente | ativa | inadimplente | cancelada | pausada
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
