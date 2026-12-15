import { DataTypes } from "sequelize";
import { sequelize } from "../database/connection.js";

const id = { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true };
const status = (padrao = "ativo") => ({ type: DataTypes.STRING(30), allowNull: false, defaultValue: padrao });

// Os nomes singular/plural são fixados em Mentoria e Meta: o Sequelize
// "singularizaria" pelo inglês ("Mentorium", "Metum") nas associações.
//
// Carreira → Mentoria (curso preparatório de um concurso) → Metas (módulos
// numerados) → disciplinas da meta → conteúdos. Cada ciclo é uma etapa
// avaliativa (conteúdo, revisão ou estudo reverso).

export const Carreira = sequelize.define(
  "Carreira",
  { id, nome: { type: DataTypes.STRING(255), allowNull: false }, descricao: DataTypes.TEXT, imagemUrl: DataTypes.STRING(500), nivelConcurso: DataTypes.STRING(30), status: status("ativa") },
  { tableName: "carreiras" },
);

export const Mentoria = sequelize.define(
  "Mentoria",
  {
    id,
    carreiraId: DataTypes.INTEGER,
    nome: { type: DataTypes.STRING(255), allowNull: false },
    descricao: DataTypes.TEXT,
    imagemUrl: DataTypes.STRING(500),
    imagemVerticalUrl: DataTypes.STRING(500),
    banca: DataTypes.STRING(255),
    cargo: DataTypes.STRING(255),
    nivelConcurso: DataTypes.STRING(30),
    tipo: { type: DataTypes.STRING(30), allowNull: false, defaultValue: "completa" },
    status: status("ativa"),
    // Regras próprias desta mentoria; o que faltar vem da configuração global "progressao".
    regras: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    professorId: DataTypes.INTEGER,
    // Editados só no painel novo (a sincronização não toca): vídeo de
    // apresentação (id do YouTube) e dúvidas frequentes [{ pergunta, resposta }].
    videoApresentacao: DataTypes.STRING(120),
    faq: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    // Nome, descrição etc. alterados no painel: a sincronização não sobrescreve.
    editadaPainel: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { tableName: "mentorias", name: { singular: "Mentoria", plural: "Mentorias" }, indexes: [{ fields: ["status"] }, { fields: ["carreira_id"] }] },
);

export const Disciplina = sequelize.define(
  "Disciplina",
  { id, nome: { type: DataTypes.STRING(255), allowNull: false }, descricao: DataTypes.TEXT, cor: DataTypes.STRING(20), imagemUrl: DataTypes.STRING(500), status: status() },
  { tableName: "disciplinas" },
);

export const Conteudo = sequelize.define(
  "Conteudo",
  { id, disciplinaPrincipalId: DataTypes.INTEGER, parentId: DataTypes.INTEGER, nome: { type: DataTypes.STRING(255), allowNull: false }, descricao: DataTypes.TEXT, status: status() },
  { tableName: "conteudos", indexes: [{ fields: ["disciplina_principal_id"] }, { fields: ["parent_id"] }] },
);

export const DisciplinaConteudo = sequelize.define(
  "DisciplinaConteudo",
  { id, disciplinaId: { type: DataTypes.INTEGER, allowNull: false }, conteudoId: { type: DataTypes.INTEGER, allowNull: false }, tipoVinculo: { type: DataTypes.STRING(30), defaultValue: "principal" }, ordem: { type: DataTypes.INTEGER, defaultValue: 0 }, status: status() },
  { tableName: "disciplina_conteudos", indexes: [{ fields: ["disciplina_id"] }, { fields: ["conteudo_id"] }] },
);

export const Meta = sequelize.define(
  "Meta",
  { id, mentoriaId: { type: DataTypes.INTEGER, allowNull: false }, numero: { type: DataTypes.INTEGER, defaultValue: 0 }, ordem: { type: DataTypes.INTEGER, defaultValue: 0 }, titulo: DataTypes.STRING(255), descricao: DataTypes.TEXT, status: status("ativa"), editadaPainel: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false } },
  { tableName: "metas", name: { singular: "Meta", plural: "Metas" }, indexes: [{ fields: ["mentoria_id", "ordem"] }] },
);

// modo: ativa (gera ciclos de conteúdo), estudo_reverso, especifica, inativa.
export const MetaDisciplina = sequelize.define(
  "MetaDisciplina",
  { id, metaId: { type: DataTypes.INTEGER, allowNull: false }, disciplinaId: { type: DataTypes.INTEGER, allowNull: false }, modo: { type: DataTypes.STRING(30), defaultValue: "ativa" }, ordem: { type: DataTypes.INTEGER, defaultValue: 0 }, status: status("ativa") },
  { tableName: "meta_disciplinas", indexes: [{ fields: ["meta_id"] }, { fields: ["disciplina_id"] }] },
);

export const MetaDisciplinaConteudo = sequelize.define(
  "MetaDisciplinaConteudo",
  { id, metaDisciplinaId: { type: DataTypes.INTEGER, allowNull: false }, conteudoId: { type: DataTypes.INTEGER, allowNull: false }, ordem: { type: DataTypes.INTEGER, defaultValue: 0 }, status: status() },
  { tableName: "meta_disciplina_conteudos", indexes: [{ fields: ["meta_disciplina_id"] }] },
);

export const TIPOS_CICLO = ["conteudo", "revisao", "estudo_reverso"];

export const Ciclo = sequelize.define(
  "Ciclo",
  {
    id,
    mentoriaId: { type: DataTypes.INTEGER, allowNull: false },
    metaId: DataTypes.INTEGER,
    metaDisciplinaId: DataTypes.INTEGER,
    disciplinaId: { type: DataTypes.INTEGER, allowNull: false },
    conteudoId: DataTypes.INTEGER,
    tipo: { type: DataTypes.STRING(30), allowNull: false, defaultValue: "conteudo" },
    titulo: DataTypes.STRING(255),
    questoesPrevistas: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    // null = herda da mentoria / configuração global (nada fixo no código).
    percentualMinimo: DataTypes.DECIMAL(5, 2),
    maxTentativas: DataTypes.INTEGER,
    ordem: { type: DataTypes.INTEGER, defaultValue: 0 },
    status: status(),
    // Alterado no painel (título, ordem, conteúdos): a sincronização não mexe mais.
    editadoPainel: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { tableName: "ciclos", indexes: [{ fields: ["mentoria_id", "meta_id"] }, { fields: ["disciplina_id"] }, { fields: ["status"] }] },
);

export const CicloConteudo = sequelize.define(
  "CicloConteudo",
  { id, cicloId: { type: DataTypes.INTEGER, allowNull: false }, conteudoId: { type: DataTypes.INTEGER, allowNull: false }, disciplinaId: DataTypes.INTEGER, quantidadeQuestoes: { type: DataTypes.INTEGER, defaultValue: 0 }, ordem: { type: DataTypes.INTEGER, defaultValue: 0 } },
  { tableName: "ciclo_conteudos", indexes: [{ unique: true, fields: ["ciclo_id", "conteudo_id"] }] },
);

export const Matricula = sequelize.define(
  "Matricula",
  {
    id,
    usuarioId: { type: DataTypes.INTEGER, allowNull: false },
    mentoriaId: { type: DataTypes.INTEGER, allowNull: false },
    // ativa | pausada | cancelada | concluida | expirada
    status: status("ativa"),
    dataInicio: DataTypes.DATEONLY,
    dataFim: DataTypes.DATEONLY,
    origem: { type: DataTypes.STRING(50), defaultValue: "admin" },
    observacoes: DataTypes.TEXT,
    assinaturaId: DataTypes.INTEGER,
    // Alterada no painel: a sincronização com o sistema antigo não mexe mais.
    editadaPainel: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { tableName: "matriculas", indexes: [{ fields: ["usuario_id"] }, { fields: ["mentoria_id"] }, { fields: ["status"] }] },
);

// Progresso do aluno em cada ciclo. "liberadoAdmin" e "passadoDireto" vêm do
// painel; "liberadoLegado" guarda o que já estava aberto no sistema antigo,
// para ninguém perder acesso na migração.
export const ProgressoCiclo = sequelize.define(
  "ProgressoCiclo",
  {
    id,
    usuarioId: { type: DataTypes.INTEGER, allowNull: false },
    cicloId: { type: DataTypes.INTEGER, allowNull: false },
    mentoriaId: { type: DataTypes.INTEGER, allowNull: false },
    tentativasUsadas: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    melhorPercentual: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
    aprovado: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    liberadoAdmin: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    passadoDireto: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    liberadoLegado: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    tentativasExtras: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    iniciadoEm: DataTypes.DATE,
    concluidoEm: DataTypes.DATE,
    observacaoAdmin: DataTypes.TEXT,
    origem: { type: DataTypes.STRING(30), defaultValue: "plataforma" },
    // A equipe liberou/bloqueou/passou direto aqui: a sincronização não sobrescreve.
    editadoPainel: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { tableName: "progresso_ciclos", indexes: [{ unique: true, fields: ["usuario_id", "ciclo_id"] }, { fields: ["mentoria_id", "usuario_id"] }] },
);

// Grupo de videoaulas (antigo "Recurso da Meta" / "Aula gravada"), ligado a
// mentoria/meta/disciplina/conteúdo por RecursoVinculo.
export const Recurso = sequelize.define(
  "Recurso",
  { id, titulo: { type: DataTypes.STRING(255), allowNull: false }, tipo: { type: DataTypes.STRING(30), allowNull: false, defaultValue: "meta" }, descricao: DataTypes.TEXT, duracao: DataTypes.STRING(40), materiais: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] }, ordem: { type: DataTypes.INTEGER, defaultValue: 0 }, status: status(), editadoPainel: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false } },
  { tableName: "recursos" },
);

export const RecursoVinculo = sequelize.define(
  "RecursoVinculo",
  { id, recursoId: { type: DataTypes.INTEGER, allowNull: false }, mentoriaId: DataTypes.INTEGER, metaId: DataTypes.INTEGER, disciplinaId: DataTypes.INTEGER, conteudoId: DataTypes.INTEGER },
  { tableName: "recurso_vinculos", indexes: [{ fields: ["recurso_id"] }, { fields: ["mentoria_id", "meta_id", "disciplina_id"] }] },
);

export const Aula = sequelize.define(
  "Aula",
  {
    id,
    recursoId: { type: DataTypes.INTEGER, allowNull: false },
    titulo: { type: DataTypes.STRING(255), allowNull: false },
    descricao: DataTypes.TEXT,
    // youtube hoje; panda/bunny quando houver DRM.
    provedor: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "youtube" },
    videoId: DataTypes.STRING(120),
    duracaoSegundos: DataTypes.INTEGER,
    ordem: { type: DataTypes.INTEGER, defaultValue: 0 },
    materiais: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    legadoPrestoId: DataTypes.INTEGER,
    // Alterada no painel: a sincronização com o sistema antigo deixa de sobrescrever.
    editadaPainel: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    status: status(),
  },
  { tableName: "aulas", indexes: [{ fields: ["recurso_id", "ordem"] }, { fields: ["video_id"] }] },
);

// Progresso por aluno e vídeo (pela identidade do vídeo, não pela posição:
// no sistema antigo reordenar as aulas embaralhava o progresso de todos).
export const VideoProgresso = sequelize.define(
  "VideoProgresso",
  {
    id,
    usuarioId: { type: DataTypes.INTEGER, allowNull: false },
    videoId: { type: DataTypes.STRING(120), allowNull: false },
    segundosAssistidos: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    posicaoSegundos: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    duracaoSegundos: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    percentual: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    concluida: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  { tableName: "video_progresso", indexes: [{ unique: true, fields: ["usuario_id", "video_id"] }, { fields: ["usuario_id", "updated_at"] }] },
);

export const AnotacaoAula = sequelize.define(
  "AnotacaoAula",
  { id, usuarioId: { type: DataTypes.INTEGER, allowNull: false }, aulaId: { type: DataTypes.INTEGER, allowNull: false }, texto: { type: DataTypes.TEXT, allowNull: false }, segundo: DataTypes.INTEGER },
  { tableName: "anotacoes_aula", indexes: [{ fields: ["usuario_id", "aula_id"] }] },
);

// Aula ao vivo publicada pela equipe para uma mentoria: link da transmissão
// (YouTube, Meet...) e, depois, a gravação. Só existe na plataforma nova.
export const AulaAoVivo = sequelize.define(
  "AulaAoVivo",
  {
    id,
    mentoriaId: { type: DataTypes.INTEGER, allowNull: false },
    titulo: { type: DataTypes.STRING(255), allowNull: false },
    descricao: DataTypes.TEXT,
    inicioEm: { type: DataTypes.DATE, allowNull: false },
    linkTransmissao: DataTypes.STRING(500),
    gravacaoVideoId: DataTypes.STRING(120),
    status: status(),
  },
  { tableName: "aulas_ao_vivo", name: { singular: "AulaAoVivo", plural: "AulasAoVivo" }, indexes: [{ fields: ["mentoria_id", "inicio_em"] }] },
);

// Dúvida do aluno sobre uma aula (ou geral da mentoria), respondida pela equipe.
export const Duvida = sequelize.define(
  "Duvida",
  {
    id,
    usuarioId: { type: DataTypes.INTEGER, allowNull: false },
    mentoriaId: DataTypes.INTEGER,
    aulaId: DataTypes.INTEGER,
    texto: { type: DataTypes.TEXT, allowNull: false },
    resposta: DataTypes.TEXT,
    respondidaPor: DataTypes.INTEGER,
    respondidaEm: DataTypes.DATE,
    // aberta | respondida | arquivada
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "aberta" },
  },
  { tableName: "duvidas", indexes: [{ fields: ["status", "created_at"] }, { fields: ["usuario_id", "aula_id"] }, { fields: ["mentoria_id", "usuario_id"] }] },
);
