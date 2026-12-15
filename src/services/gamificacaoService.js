import { Op, fn, col } from "sequelize";
import { somarDias } from "./pagamentos/periodos.js";
import { XpEvento, ConquistaUsuario, Avaliacao, AvaliacaoQuestao, ProgressoCiclo } from "../models/index.js";
import { lerGrupo } from "./configuracaoService.js";
import { hojeISO } from "./progressaoService.js";

// XP, sequência de dias (streak), meta diária, níveis e conquistas.
// Valores de XP e metas vêm da configuração "gamificacao".

export const CONQUISTAS = [
  { codigo: "primeira_aprovacao", titulo: "Primeira aprovação", descricao: "Aprovou a primeira etapa.", icone: "award" },
  { codigo: "sequencia_3", titulo: "Constância", descricao: "3 dias seguidos de estudo.", icone: "flame" },
  { codigo: "sequencia_7", titulo: "Semana completa", descricao: "7 dias seguidos de estudo.", icone: "flame" },
  { codigo: "sequencia_30", titulo: "Disciplina de aprovado", descricao: "30 dias seguidos de estudo.", icone: "flame" },
  { codigo: "questoes_100", titulo: "100 questões", descricao: "Respondeu 100 questões.", icone: "target" },
  { codigo: "questoes_1000", titulo: "1.000 questões", descricao: "Respondeu 1.000 questões.", icone: "target" },
  { codigo: "nota_maxima", titulo: "Gabaritou", descricao: "Tirou 100% em uma avaliação.", icone: "star" },
  { codigo: "aprovacoes_10", titulo: "Em ritmo de aprovação", descricao: "Aprovou 10 etapas.", icone: "trophy" },
  { codigo: "aprovacoes_50", titulo: "Rumo à posse", descricao: "Aprovou 50 etapas.", icone: "trophy" },
];

// Nível: cada nível pede 20% mais XP que o anterior (começa em 300).
export const nivelDe = (xp) => {
  let nivel = 1;
  let necessario = 300;
  let acumulado = 0;
  while (xp >= acumulado + necessario) {
    acumulado += necessario;
    nivel++;
    necessario = Math.round(necessario * 1.2);
  }
  return { nivel, xpNoNivel: xp - acumulado, xpProximoNivel: necessario };
};

// Idempotente: a mesma referência nunca rende XP duas vezes.
export const darXp = async ({ usuarioId, tipo, pontos, referencia, transaction }) => {
  const config = await lerGrupo("gamificacao");
  if (!config.ativa || !pontos) return null;
  const [evento, criado] = await XpEvento.findOrCreate({
    where: { usuarioId, referencia },
    defaults: { usuarioId, tipo, pontos, referencia, dia: hojeISO() },
    transaction,
  });
  return criado ? evento : null;
};

const diaAnterior = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

export const calcularSequencia = (diasComEstudo, hoje = hojeISO()) => {
  const dias = new Set(diasComEstudo);
  // Ainda não estudou hoje: a sequência de ontem continua valendo até o fim do dia.
  let cursor = dias.has(hoje) ? hoje : diaAnterior(hoje);
  let sequencia = 0;
  while (dias.has(cursor)) {
    sequencia++;
    cursor = diaAnterior(cursor);
  }
  return sequencia;
};

export const resumo = async (usuarioId) => {
  const config = await lerGrupo("gamificacao");
  const hoje = hojeISO();
  const [total, porDia, questoesHoje, conquistas] = await Promise.all([
    XpEvento.sum("pontos", { where: { usuarioId } }),
    XpEvento.findAll({ where: { usuarioId }, attributes: ["dia", [fn("SUM", col("pontos")), "xp"]], group: ["dia"], order: [["dia", "DESC"]], limit: 400, raw: true }),
    AvaliacaoQuestao.count({ where: { usuarioId, respondidaEm: { [Op.gte]: new Date(`${hoje}T00:00:00-03:00`) } } }),
    ConquistaUsuario.findAll({ where: { usuarioId }, raw: true }),
  ]);
  const xp = Number(total || 0);
  const xpHoje = Number(porDia.find((d) => d.dia === hoje)?.xp || 0);
  const sequencia = calcularSequencia(porDia.map((d) => d.dia), hoje);
  const ultimos7 = [];
  for (let i = 6, dia = hoje; i >= 0; i--) {
    ultimos7.unshift({ dia, xp: Number(porDia.find((d) => d.dia === dia)?.xp || 0) });
    dia = diaAnterior(dia);
  }
  // Calendário de estudo (12 semanas) para o mapa de calor.
  const xpDoDia = new Map(porDia.map((d) => [d.dia, Number(d.xp)]));
  const calendario = [];
  for (let i = 0, dia = hoje; i < 84; i++, dia = diaAnterior(dia)) calendario.unshift({ dia, xp: xpDoDia.get(dia) || 0 });
  const obtidas = new Map(conquistas.map((c) => [c.codigo, c]));
  return {
    ativa: config.ativa,
    xp,
    ...nivelDe(xp),
    sequencia,
    estudouHoje: xpHoje > 0,
    metaDiaria: { xp: config.metaDiariaXp, xpHoje, questoes: config.metaDiariaQuestoes, questoesHoje, atingida: xpHoje >= config.metaDiariaXp },
    ultimos7,
    calendario,
    diasEstudados84: calendario.filter((d) => d.xp > 0).length,
    conquistas: CONQUISTAS.map((c) => ({ ...c, obtida: obtidas.has(c.codigo), obtidaEm: obtidas.get(c.codigo)?.createdAt || null })),
  };
};

// Confere e concede conquistas novas; devolve as recém-obtidas (para a celebração na tela).
export const verificarConquistas = async (usuarioId, { notaMaxima = false } = {}) => {
  const jaTem = new Set((await ConquistaUsuario.findAll({ where: { usuarioId }, attributes: ["codigo"], raw: true })).map((c) => c.codigo));
  const dias = (await XpEvento.findAll({ where: { usuarioId }, attributes: ["dia"], group: ["dia"], raw: true })).map((d) => d.dia);
  const sequencia = calcularSequencia(dias);
  const [respondidas, aprovacoes] = await Promise.all([
    AvaliacaoQuestao.count({ where: { usuarioId, respostaAluno: { [Op.ne]: null } } }),
    ProgressoCiclo.count({ where: { usuarioId, aprovado: true } }),
  ]);
  const ganhou = {
    primeira_aprovacao: aprovacoes >= 1,
    sequencia_3: sequencia >= 3,
    sequencia_7: sequencia >= 7,
    sequencia_30: sequencia >= 30,
    questoes_100: respondidas >= 100,
    questoes_1000: respondidas >= 1000,
    nota_maxima: notaMaxima || (await Avaliacao.count({ where: { usuarioId, status: "finalizada", percentual: 100, totalQuestoes: { [Op.gte]: 10 } } })) > 0,
    aprovacoes_10: aprovacoes >= 10,
    aprovacoes_50: aprovacoes >= 50,
  };
  const novas = Object.entries(ganhou).filter(([codigo, ok]) => ok && !jaTem.has(codigo)).map(([codigo]) => codigo);
  if (novas.length) await ConquistaUsuario.bulkCreate(novas.map((codigo) => ({ usuarioId, codigo })), { ignoreDuplicates: true });
  return CONQUISTAS.filter((c) => novas.includes(c.codigo));
};

export const ranking = async ({ mentoriaId, dias = 30, limite = 20, usuarioId = null }) => {
  const config = await lerGrupo("gamificacao");
  if (!config.rankingAtivo) return { ativo: false, itens: [] };
  const desde = somarDias(hojeISO(), -(dias - 1));
  const { sequelize } = XpEvento;
  const [linhas] = await sequelize.query(
    `SELECT u.id, u.nome, SUM(x.pontos)::int AS xp
       FROM xp_eventos x JOIN usuarios u ON u.id = x.usuario_id
      WHERE x.dia >= :desde AND u.papel = 'ALUNO' AND u.status = 'ativo'
        ${mentoriaId ? "AND EXISTS (SELECT 1 FROM matriculas m WHERE m.usuario_id = u.id AND m.mentoria_id = :mentoriaId AND m.status = 'ativa')" : ""}
      GROUP BY u.id, u.nome ORDER BY xp DESC LIMIT :limite`,
    { replacements: { desde, mentoriaId, limite } },
  );
  const nomePublico = (nome) => {
    if (config.rankingMostrarNomeCompleto) return nome;
    const partes = String(nome || "").trim().split(/\s+/);
    return partes.length > 1 ? `${partes[0]} ${partes[partes.length - 1][0]}.` : partes[0];
  };
  return { ativo: true, dias, itens: linhas.map((l, i) => ({ posicao: i + 1, eu: l.id === usuarioId, nome: nomePublico(l.nome), xp: l.xp })) };
};
