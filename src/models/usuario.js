import { DataTypes } from "sequelize";
import { sequelize } from "../database/connection.js";

export const PAPEIS = ["ADMIN", "GESTOR", "PROFESSOR", "ATENDENTE", "ALUNO"];

// Identidade única do sistema: alunos e equipe. O id do aluno migrado é o
// mesmo ID do wp_users antigo (no sistema antigo havia dois ids misturados,
// wp_users.ID e ma_alunos.id; aqui só existe este).
export const Usuario = sequelize.define(
  "Usuario",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    nome: { type: DataTypes.STRING(255), allowNull: false },
    email: { type: DataTypes.STRING(190), allowNull: false, unique: true, set(v) { this.setDataValue("email", String(v || "").trim().toLowerCase()); } },
    senhaHash: { type: DataTypes.STRING(255), allowNull: false },
    // "bcrypt" (nosso) ou "wordpress" (hash herdado, trocado no 1º login).
    senhaFormato: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "bcrypt" },
    papel: { type: DataTypes.ENUM(...PAPEIS), allowNull: false, defaultValue: "ALUNO" },
    status: { type: DataTypes.ENUM("ativo", "bloqueado"), allowNull: false, defaultValue: "ativo" },
    telefone: { type: DataTypes.STRING(20) },
    cpf: { type: DataTypes.STRING(14) },
    endereco: { type: DataTypes.TEXT },
    avatarUrl: { type: DataTypes.STRING(500) },
    // Dados comerciais do CRM antigo (valor, sinal, parcelas, quem matriculou...).
    crm: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    preferencias: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    ultimoAcessoEm: { type: DataTypes.DATE },
    // Sessão única: tokens com versão menor são recusados (logout em todos os aparelhos).
    versaoSessao: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    tentativasLogin: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    bloqueadoAte: { type: DataTypes.DATE },
    resetSenhaHash: { type: DataTypes.STRING(128) },
    resetSenhaExpira: { type: DataTypes.DATE },
    consentimentoLgpdEm: { type: DataTypes.DATE },
    legadoLogin: { type: DataTypes.STRING(120) },
    origem: { type: DataTypes.STRING(30), allowNull: false, defaultValue: "plataforma" },
  },
  {
    tableName: "usuarios",
    indexes: [{ fields: ["papel"] }, { fields: ["status"] }, { fields: ["ultimo_acesso_em"] }],
    defaultScope: { attributes: { exclude: ["senhaHash", "resetSenhaHash", "resetSenhaExpira"] } },
    scopes: { comSenha: { attributes: { include: ["senhaHash", "senhaFormato"] } } },
  },
);

export const ObservacaoAluno = sequelize.define(
  "ObservacaoAluno",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    usuarioId: { type: DataTypes.INTEGER, allowNull: false },
    autorId: { type: DataTypes.INTEGER },
    texto: { type: DataTypes.TEXT, allowNull: false },
  },
  { tableName: "observacoes_aluno", indexes: [{ fields: ["usuario_id"] }] },
);

export const Notificacao = sequelize.define(
  "Notificacao",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    usuarioId: { type: DataTypes.INTEGER, allowNull: false },
    tipo: { type: DataTypes.STRING(40), allowNull: false, defaultValue: "aviso" },
    titulo: { type: DataTypes.STRING(200), allowNull: false },
    mensagem: { type: DataTypes.TEXT },
    link: { type: DataTypes.STRING(300) },
    lidaEm: { type: DataTypes.DATE },
  },
  { tableName: "notificacoes", indexes: [{ fields: ["usuario_id", "lida_em"] }] },
);
