import { Op, fn, col } from "sequelize";
import { somarDias } from "./pagamentos/periodos.js";
import {
  XpEvento, ConquistaUsuario, Avaliacao, AvaliacaoQuestao, ProgressoCiclo, VisitaDia, VideoProgresso, Duvida, Mentoria,
} from "../models/index.js";
import { lerGrupo } from "./configuracaoService.js";
import { hojeISO } from "./progressaoService.js";

// XP, sequência de dias (streak), meta diária, níveis, medalhas e troféus.
// Valores de XP e metas vêm da configuração "gamificacao".
//
// Medalhas são marcos menores; troféus, os grandes. Cada uma tem um nível
// (bronze, prata, ouro). As "repetíveis" podem ser ganhas de novo: presença
// a cada mês, mentoria concluída a cada mentoria. Ficam todas no histórico.

export const NIVEIS = ["bronze", "prata", "ouro"];

export const CONQUISTAS = [
  // Provas e etapas
  { codigo: "primeira_aprovacao", tipo: "medalha", nivel: "bronze", categoria: "provas", titulo: "Primeira aprovação", descricao: "Aprovou a primeira etapa.", icone: "award" },
  { codigo: "aprovacoes_10", tipo: "medalha", nivel: "prata", categoria: "provas", titulo: "Em ritmo de aprovação", descricao: "Aprovou 10 etapas.", icone: "award" },
  { codigo: "aprovacoes_50", tipo: "trofeu", nivel: "ouro", categoria: "provas", titulo: "Rumo à posse", descricao: "Aprovou 50 etapas.", icone: "trophy" },
  { codigo: "nota_maxima", tipo: "medalha", nivel: "ouro", categoria: "provas", titulo: "Gabaritou", descricao: "Tirou 100% em uma prova de 10 questões ou mais.", icone: "star" },
  { codigo: "questoes_100", tipo: "medalha", nivel: "bronze", categoria: "provas", titulo: "100 questões", descricao: "Respondeu 100 questões.", icone: "target" },
  { codigo: "questoes_1000", tipo: "trofeu", nivel: "prata", categoria: "provas", titulo: "1.000 questões", descricao: "Respondeu 1.000 questões.", icone: "target" },
  // Constância
  { codigo: "sequencia_3", tipo: "medalha", nivel: "bronze", categoria: "constancia", titulo: "Constância", descricao: "3 dias seguidos de estudo.", icone: "flame" },
  { codigo: "sequencia_7", tipo: "medalha", nivel: "prata", categoria: "constancia", titulo: "Semana completa", descricao: "7 dias seguidos de estudo.", icone: "flame" },
  { codigo: "sequencia_30", tipo: "trofeu", nivel: "ouro", categoria: "constancia", titulo: "Disciplina de aprovado", descricao: "30 dias seguidos de estudo.", icone: "flame" },
  // Presença no mês (repetível: uma vez por mês)
  { codigo: "presenca_bronze", tipo: "trofeu", nivel: "bronze", categoria: "presenca", repete: "mes", dias: 10, titulo: "Presença de bronze", descricao: "Entrou na plataforma em 10 dias diferentes no mês.", icone: "calendar" },
  { codigo: "presenca_prata", tipo: "trofeu", nivel: "prata", categoria: "presenca", repete: "mes", dias: 15, titulo: "Presença de prata", descricao: "Entrou na plataforma em 15 dias diferentes no mês.", icone: "calendar" },
  { codigo: "presenca_ouro", tipo: "trofeu", nivel: "ouro", categoria: "presenca", repete: "mes", dias: 22, titulo: "Presença de ouro", descricao: "Entrou na plataforma em 22 dias diferentes no mês.", icone: "calendar" },
  // Aulas
  { codigo: "aulas_10", tipo: "medalha", nivel: "bronze", categoria: "aulas", titulo: "10 aulas assistidas", descricao: "Assistiu 10 videoaulas até o fim.", icone: "play" },
  { codigo: "aulas_50", tipo: "trofeu", nivel: "prata", categoria: "aulas", titulo: "Maratonista", descricao: "Assistiu 50 videoaulas até o fim.", icone: "play" },
  { codigo: "aulas_150", tipo: "trofeu", nivel: "ouro", categoria: "aulas", titulo: "Incansável", descricao: "Assistiu 150 videoaulas até o fim.", icone: "play" },
  { codigo: "maratona_dia", tipo: "medalha", nivel: "prata", categoria: "aulas", titulo: "Maratona do dia", descricao: "Concluiu 5 aulas no mesmo dia.", icone: "zap" },
  // Trilha: metas e mentorias
  { codigo: "meta_concluida", tipo: "medalha", nivel: "bronze", categoria: "trilha", titulo: "Primeira meta concluída", descricao: "Aprovou todas as etapas de uma meta.", icone: "flag" },
  { codigo: "metas_5", tipo: "trofeu", nivel: "prata", categoria: "trilha", titulo: "5 metas concluídas", descricao: "Concluiu 5 metas inteiras.", icone: "flag" },
  { codigo: "mentoria_concluida", tipo: "trofeu", nivel: "ouro", categoria: "trilha", repete: "mentoria", titulo: "Mentoria concluída", descricao: "Aprovou todas as etapas de uma mentoria.", icone: "graduation" },
  // Participação
  { codigo: "primeira_duvida", tipo: "medalha", nivel: "bronze", categoria: "participacao", titulo: "Curioso", descricao: "Mandou a primeira dúvida numa aula.", icone: "message" },
  { codigo: "resumos_10", tipo: "medalha", nivel: "prata", categoria: "participacao", titulo: "Caderno em dia", descricao: "Escreveu 10 resumos de aula.", icone: "notebook" },
];

const CATALOGO = new Map(CONQUISTAS.map((c) => [c.codigo, c]));
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const nomeMes = (mes) => {
  const [a, m] = String(mes || "").split("-").map(Number);
  return a && m ? `${MESES[m - 1]} de ${a}` : "";
};

// Uma linha do histórico (ConquistaUsuario) com título e contexto.
const descrever = (linha) => {
  const [base] = String(linha.codigo).split(":");
  const c = CATALOGO.get(base);
  if (!c) return null;
  const d = linha.detalhe || {};
  const contexto = c.repete === "mes" ? nomeMes(d.mes) : c.repete === "mentoria" ? d.mentoria || "" : "";
  return {
    id: linha.id, codigo: base, tipo: c.tipo, nivel: c.nivel, categoria: c.categoria, icone: c.icone,
    titulo: c.titulo, contexto, descricao: c.descricao, em: linha.createdAt, vista: Boolean(linha.vistaEm),
  };
};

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

const diaAnterior = (iso) => somarDias(iso, -1);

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

export const xpTotal = async (usuarioId) => Number((await XpEvento.sum("pontos", { where: { usuarioId } })) || 0);

export const resumo = async (usuarioId) => {
  const config = await lerGrupo("gamificacao");
  const hoje = hojeISO();
  const [total, porDia, questoesHoje, linhas, presencaMes] = await Promise.all([
    xpTotal(usuarioId),
    XpEvento.findAll({ where: { usuarioId }, attributes: ["dia", [fn("SUM", col("pontos")), "xp"]], group: ["dia"], order: [["dia", "DESC"]], limit: 400, raw: true }),
    AvaliacaoQuestao.count({ where: { usuarioId, respondidaEm: { [Op.gte]: new Date(`${hoje}T00:00:00-03:00`) } } }),
    ConquistaUsuario.findAll({ where: { usuarioId }, order: [["createdAt", "DESC"]], raw: true }),
    VisitaDia.count({ where: { usuarioId, dia: { [Op.gte]: `${hoje.slice(0, 7)}-01` } } }),
  ]);
  const xp = total;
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
  const historico = linhas.map(descrever).filter(Boolean);
  const porCodigo = new Map();
  for (const h of historico) porCodigo.set(h.codigo, [...(porCodigo.get(h.codigo) || []), h]);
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
    presencaMes: { dias: presencaMes, mes: nomeMes(hoje.slice(0, 7)), metas: CONQUISTAS.filter((c) => c.repete === "mes").map((c) => ({ nivel: c.nivel, dias: c.dias })) },
    conquistas: CONQUISTAS.map((c) => {
      const ganhas = porCodigo.get(c.codigo) || [];
      return {
        codigo: c.codigo, tipo: c.tipo, nivel: c.nivel, categoria: c.categoria, titulo: c.titulo, descricao: c.descricao, icone: c.icone, repete: c.repete || null,
        obtida: ganhas.length > 0, vezes: ganhas.length, obtidaEm: ganhas[0]?.em || null,
      };
    }),
    historico,
  };
};

// Medalhas e troféus que o Aprovinho exibe, e as conquistas ainda não comemoradas.
export const vitrine = async (usuarioId) => {
  const historico = (await ConquistaUsuario.findAll({ where: { usuarioId }, order: [["createdAt", "DESC"]], raw: true })).map(descrever).filter(Boolean);
  const medalhas = historico.filter((h) => h.tipo === "medalha");
  const trofeus = historico.filter((h) => h.tipo === "trofeu");
  const melhor = (lista) => NIVEIS.slice().reverse().find((n) => lista.some((h) => h.nivel === n)) || null;
  return {
    medalhas: medalhas.length,
    trofeus: trofeus.length,
    melhorMedalha: melhor(medalhas),
    // Os mais valiosos primeiro; no empate, os mais recentes.
    destaques: [...trofeus].sort((a, b) => NIVEIS.indexOf(b.nivel) - NIVEIS.indexOf(a.nivel) || new Date(b.em) - new Date(a.em)).slice(0, 3),
    novas: historico.filter((h) => !h.vista).slice(0, 5),
    totalNovas: historico.filter((h) => !h.vista).length,
  };
};

export const marcarVistas = async (usuarioId) => {
  const [n] = await ConquistaUsuario.update({ vistaEm: new Date() }, { where: { usuarioId, vistaEm: null } });
  return n;
};

// Confere e concede conquistas novas; devolve as recém-obtidas (para a celebração na tela).
// Chamada a cada tela (pelo mascote), então só recalcula de tempos em tempos,
// a não ser depois de uma prova ou aula (forcar).
const ultimaVerificacao = new Map();
const INTERVALO_VERIFICACAO = 3 * 60_000;

export const verificarConquistas = async (usuarioId, { notaMaxima = false, forcar = false } = {}) => {
  const config = await lerGrupo("gamificacao");
  if (!config.ativa) return [];
  const agora = Date.now();
  if (!forcar && agora - (ultimaVerificacao.get(usuarioId) || 0) < INTERVALO_VERIFICACAO) return [];
  ultimaVerificacao.set(usuarioId, agora);
  if (ultimaVerificacao.size > 20_000) ultimaVerificacao.clear();

  const hoje = hojeISO();
  const mes = hoje.slice(0, 7);
  const { sequelize } = XpEvento;
  const q = async (sql) => (await sequelize.query(sql, { replacements: { u: usuarioId } }))[0];
  const [jaTem, dias, respondidas, aprovacoes, presenca, aulas, [maratona], trilha, duvidas, resumos, gabaritou] = await Promise.all([
    ConquistaUsuario.findAll({ where: { usuarioId }, attributes: ["codigo"], raw: true }).then((l) => new Set(l.map((c) => c.codigo))),
    XpEvento.findAll({ where: { usuarioId }, attributes: ["dia"], group: ["dia"], raw: true }).then((l) => l.map((d) => d.dia)),
    AvaliacaoQuestao.count({ where: { usuarioId, respostaAluno: { [Op.ne]: null } } }),
    ProgressoCiclo.count({ where: { usuarioId, [Op.or]: [{ aprovado: true }, { passadoDireto: true }] } }),
    VisitaDia.count({ where: { usuarioId, dia: { [Op.gte]: `${mes}-01` } } }),
    VideoProgresso.count({ where: { usuarioId, concluida: true } }),
    q(`SELECT COALESCE(MAX(n), 0)::int AS n FROM (SELECT COUNT(*) AS n FROM xp_eventos WHERE usuario_id = :u AND tipo = 'aula' GROUP BY dia) x`),
    // Metas e mentorias com todas as etapas ativas aprovadas.
    q(`WITH etapas AS (
         SELECT c.id, c.meta_id, c.mentoria_id FROM ciclos c
           JOIN metas mt ON mt.id = c.meta_id AND mt.status NOT IN ('removido_legado', 'inativa')
          WHERE c.status = 'ativo' AND c.mentoria_id IN (SELECT DISTINCT mentoria_id FROM progresso_ciclos WHERE usuario_id = :u)
       ), feitas AS (
         SELECT ciclo_id FROM progresso_ciclos WHERE usuario_id = :u AND (aprovado OR passado_direto)
       ), por_meta AS (
         SELECT e.mentoria_id, e.meta_id, COUNT(*) AS total, COUNT(f.ciclo_id) AS ok FROM etapas e LEFT JOIN feitas f ON f.ciclo_id = e.id GROUP BY 1, 2
       )
       SELECT mentoria_id AS "mentoriaId", COUNT(*)::int AS metas, COUNT(*) FILTER (WHERE ok = total)::int AS concluidas FROM por_meta GROUP BY 1`),
    Duvida.count({ where: { usuarioId } }),
    q(`SELECT COUNT(*)::int AS n FROM anotacoes_aula WHERE usuario_id = :u AND LENGTH(texto) >= 40`).then(([l]) => l.n),
    notaMaxima ? true : Avaliacao.count({ where: { usuarioId, status: "finalizada", percentual: 100, totalQuestoes: { [Op.gte]: 10 } } }).then((n) => n > 0),
  ]);
  const sequencia = calcularSequencia(dias, hoje);
  const metasConcluidas = trilha.reduce((s, m) => s + m.concluidas, 0);

  const ganhou = [];
  const se = (cond, codigo, chave = null, detalhe = {}) => {
    if (cond) ganhou.push({ codigo: chave ? `${codigo}:${chave}` : codigo, base: codigo, detalhe });
  };
  se(aprovacoes >= 1, "primeira_aprovacao");
  se(aprovacoes >= 10, "aprovacoes_10");
  se(aprovacoes >= 50, "aprovacoes_50");
  se(gabaritou, "nota_maxima");
  se(respondidas >= 100, "questoes_100");
  se(respondidas >= 1000, "questoes_1000");
  se(sequencia >= 3, "sequencia_3");
  se(sequencia >= 7, "sequencia_7");
  se(sequencia >= 30, "sequencia_30");
  for (const c of CONQUISTAS.filter((x) => x.repete === "mes")) se(presenca >= c.dias, c.codigo, mes, { mes, dias: presenca });
  se(aulas >= 10, "aulas_10");
  se(aulas >= 50, "aulas_50");
  se(aulas >= 150, "aulas_150");
  se(maratona.n >= 5, "maratona_dia");
  se(metasConcluidas >= 1, "meta_concluida");
  se(metasConcluidas >= 5, "metas_5");
  const concluidas = trilha.filter((m) => m.metas > 0 && m.concluidas === m.metas);
  if (concluidas.length) {
    const nomes = new Map((await Mentoria.findAll({ where: { id: concluidas.map((m) => m.mentoriaId) }, attributes: ["id", "nome"], raw: true })).map((m) => [m.id, m.nome]));
    for (const m of concluidas) se(true, "mentoria_concluida", m.mentoriaId, { mentoriaId: m.mentoriaId, mentoria: nomes.get(m.mentoriaId) || "" });
  }
  se(duvidas >= 1, "primeira_duvida");
  se(resumos >= 10, "resumos_10");

  const novas = ganhou.filter((g) => !jaTem.has(g.codigo));
  if (!novas.length) return [];
  await ConquistaUsuario.bulkCreate(novas.map((g) => ({ usuarioId, codigo: g.codigo, detalhe: g.detalhe })), { ignoreDuplicates: true });
  return novas.map((g) => {
    const c = CATALOGO.get(g.base);
    return { codigo: g.base, tipo: c.tipo, nivel: c.nivel, icone: c.icone, titulo: c.titulo, contexto: descrever({ codigo: g.codigo, detalhe: g.detalhe })?.contexto || "" };
  });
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
