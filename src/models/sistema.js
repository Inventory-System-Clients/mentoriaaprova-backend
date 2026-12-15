import { DataTypes } from "sequelize";
import { sequelize } from "../database/connection.js";

const id = { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true };

// Chave/valor das regras administráveis (progressão, gamificação, cobrança,
// mensagens...). Os padrões ficam em services/configuracaoService.js.
export const Configuracao = sequelize.define(
  "Configuracao",
  { chave: { type: DataTypes.STRING(80), primaryKey: true }, valor: { type: DataTypes.JSONB, allowNull: false }, atualizadoPor: DataTypes.INTEGER },
  { tableName: "configuracoes" },
);

export const LogAuditoria = sequelize.define(
  "LogAuditoria",
  { id, usuarioId: DataTypes.INTEGER, acao: { type: DataTypes.STRING(80), allowNull: false }, entidade: DataTypes.STRING(60), entidadeId: DataTypes.STRING(60), detalhes: { type: DataTypes.JSONB, defaultValue: {} }, ip: DataTypes.STRING(64), userAgent: DataTypes.STRING(300) },
  { tableName: "logs_auditoria", updatedAt: false, indexes: [{ fields: ["entidade", "entidade_id"] }, { fields: ["usuario_id"] }, { fields: ["created_at"] }] },
);

export const SincronizacaoLegado = sequelize.define(
  "SincronizacaoLegado",
  { id, origem: { type: DataTypes.STRING(20), defaultValue: "manual" }, status: { type: DataTypes.STRING(20), defaultValue: "executando" }, inicio: DataTypes.DATE, fim: DataTypes.DATE, resumo: { type: DataTypes.JSONB, defaultValue: {} }, erro: DataTypes.TEXT },
  { tableName: "sincronizacoes_legado" },
);

// Gamificação: cada evento de XP tem uma referência única (idempotência:
// a mesma aprovação nunca dá XP duas vezes).
export const XpEvento = sequelize.define(
  "XpEvento",
  { id, usuarioId: { type: DataTypes.INTEGER, allowNull: false }, tipo: { type: DataTypes.STRING(40), allowNull: false }, pontos: { type: DataTypes.INTEGER, allowNull: false }, referencia: { type: DataTypes.STRING(120), allowNull: false }, dia: { type: DataTypes.DATEONLY, allowNull: false } },
  { tableName: "xp_eventos", updatedAt: false, indexes: [{ unique: true, fields: ["usuario_id", "referencia"] }, { fields: ["usuario_id", "dia"] }] },
);

export const ConquistaUsuario = sequelize.define(
  "ConquistaUsuario",
  // Repetíveis (presença do mês, mentoria concluída) gravam "codigo:chave" e o
// contexto em "detalhe" ({ mes } ou { mentoriaId, mentoria }).
  { id, usuarioId: { type: DataTypes.INTEGER, allowNull: false }, codigo: { type: DataTypes.STRING(100), allowNull: false }, detalhe: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} }, vistaEm: DataTypes.DATE },
  { tableName: "conquistas_usuario", updatedAt: false, indexes: [{ unique: true, fields: ["usuario_id", "codigo"] }] },
);

// Um registro por aluno por dia em que abriu a plataforma (o mascote usa
// para saber se o aluno tem aparecido, mesmo sem login novo).
export const VisitaDia = sequelize.define(
  "VisitaDia",
  { id, usuarioId: { type: DataTypes.INTEGER, allowNull: false }, dia: { type: DataTypes.DATEONLY, allowNull: false } },
  { tableName: "visitas_dia", updatedAt: false, indexes: [{ unique: true, fields: ["usuario_id", "dia"] }] },
);

// Fila e histórico das mensagens de WhatsApp do Aprovinho (e de testes/envios
// manuais). "referencia" impede a mesma mensagem duas vezes (ex.: saudade de
// 7 dias do mesmo período sem estudo).
export const MensagemWhatsapp = sequelize.define(
  "MensagemWhatsapp",
  {
    id,
    usuarioId: DataTypes.INTEGER,
    telefone: { type: DataTypes.STRING(20), allowNull: false },
    tipo: { type: DataTypes.STRING(30), allowNull: false },
    texto: { type: DataTypes.TEXT, allowNull: false },
    // pendente | enviada | simulada | erro | cancelada
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "pendente" },
    tentativas: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    erro: DataTypes.STRING(500),
    referencia: DataTypes.STRING(160),
    enviadaEm: DataTypes.DATE,
    criadaPor: DataTypes.INTEGER,
  },
  { tableName: "mensagens_whatsapp", indexes: [{ unique: true, fields: ["referencia"] }, { fields: ["status", "created_at"] }, { fields: ["usuario_id", "created_at"] }] },
);
