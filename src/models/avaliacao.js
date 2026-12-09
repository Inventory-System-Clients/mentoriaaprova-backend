import { DataTypes } from "sequelize";
import { sequelize } from "../database/connection.js";

const id = { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true };

export const Banca = sequelize.define("Banca", { id, nome: { type: DataTypes.STRING(255), allowNull: false }, status: { type: DataTypes.STRING(30), defaultValue: "ativo" } }, { tableName: "bancas", indexes: [{ fields: ["nome"] }] });

export const Orgao = sequelize.define("Orgao", { id, nome: { type: DataTypes.STRING(255), allowNull: false }, sigla: DataTypes.STRING(80), status: { type: DataTypes.STRING(30), defaultValue: "ativo" } }, { tableName: "orgaos", indexes: [{ fields: ["nome"] }] });

// tipo: me5 (A–E), me4 (A–D), ce (certo/errado).
export const Questao = sequelize.define(
  "Questao",
  {
    id,
    codigo: DataTypes.STRING(120),
    fonte: { type: DataTypes.STRING(80), defaultValue: "manual" },
    disciplinaId: DataTypes.INTEGER,
    conteudoId: DataTypes.INTEGER,
    bancaId: DataTypes.INTEGER,
    orgaoId: DataTypes.INTEGER,
    banca: DataTypes.STRING(255),
    orgao: DataTypes.STRING(255),
    cargo: DataTypes.STRING(255),
    ano: DataTypes.STRING(20),
    tipo: { type: DataTypes.STRING(10), allowNull: false, defaultValue: "me5" },
    dificuldade: DataTypes.STRING(20),
    enunciado: DataTypes.TEXT,
    textoRelacionado: DataTypes.TEXT,
    alternativas: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    respostaCorreta: DataTypes.STRING(50),
    comentario: DataTypes.TEXT,
    imagens: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    status: { type: DataTypes.STRING(30), allowNull: false, defaultValue: "ativa" },
  },
  {
    tableName: "questoes",
    indexes: [{ fields: ["conteudo_id"] }, { fields: ["disciplina_id"] }, { fields: ["codigo"] }, { fields: ["banca"] }, { fields: ["status"] }],
    // O gabarito nunca sai daqui sem pedido explícito (o sistema antigo mandava no HTML).
    defaultScope: { attributes: { exclude: ["respostaCorreta", "comentario"] } },
    scopes: { comGabarito: {} },
  },
);

// Uma tentativa de avaliação de um ciclo. A nota é sempre calculada no
// servidor. "verificada=false" marca notas vindas do sistema antigo, onde o
// navegador mandava o "acertou" e o servidor só somava.
export const Avaliacao = sequelize.define(
  "Avaliacao",
  {
    id,
    usuarioId: { type: DataTypes.INTEGER, allowNull: false },
    mentoriaId: DataTypes.INTEGER,
    cicloId: DataTypes.INTEGER,
    tipo: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "ciclo" },
    tentativaNumero: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "aberta" },
    totalQuestoes: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    respondidas: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    acertos: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    erros: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    percentual: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
    percentualMinimo: DataTypes.DECIMAL(5, 2),
    // Nota como estava gravada no sistema antigo (antes do recálculo pelo gabarito).
    percentualOriginal: DataTypes.DECIMAL(5, 2),
    aprovado: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    tempoLimiteSegundos: DataTypes.INTEGER,
    iniciadoEm: DataTypes.DATE,
    finalizadoEm: DataTypes.DATE,
    origem: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "plataforma" },
    verificada: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  },
  { tableName: "avaliacoes", indexes: [{ fields: ["usuario_id", "ciclo_id"] }, { fields: ["status"] }, { fields: ["finalizado_em"] }, { fields: ["usuario_id", "finalizado_em"] }, { fields: ["mentoria_id", "usuario_id"] }] },
);

export const AvaliacaoQuestao = sequelize.define(
  "AvaliacaoQuestao",
  {
    id,
    avaliacaoId: { type: DataTypes.INTEGER, allowNull: false },
    questaoId: { type: DataTypes.INTEGER, allowNull: false },
    usuarioId: { type: DataTypes.INTEGER, allowNull: false },
    conteudoId: DataTypes.INTEGER,
    ordem: { type: DataTypes.INTEGER, defaultValue: 0 },
    respostaAluno: DataTypes.STRING(50),
    acertou: DataTypes.BOOLEAN,
    respondidaEm: DataTypes.DATE,
  },
  { tableName: "avaliacao_questoes", indexes: [{ unique: true, fields: ["avaliacao_id", "questao_id"] }, { fields: ["usuario_id", "questao_id"] }, { fields: ["conteudo_id"] }, { fields: ["respondida_em"] }, { fields: ["questao_id"] }] },
);

export const QuestaoReporte = sequelize.define(
  "QuestaoReporte",
  { id, questaoId: { type: DataTypes.INTEGER, allowNull: false }, usuarioId: DataTypes.INTEGER, motivo: DataTypes.STRING(80), texto: DataTypes.TEXT, status: { type: DataTypes.STRING(20), defaultValue: "pendente" } },
  { tableName: "questao_reportes", indexes: [{ fields: ["status"] }] },
);
