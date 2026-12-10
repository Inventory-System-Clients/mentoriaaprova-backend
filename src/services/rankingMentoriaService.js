import { sequelize } from "../database/connection.js";
import { lerGrupo } from "./configuracaoService.js";
import { memo } from "../utils/cache.js";
import { capitalizar } from "./whatsapp/mensagens.js";

// Ranking de cada mentoria: pontos por tempo de aula assistido, dias ativos,
// provas (feitas, aprovadas e acertos), dúvidas enviadas e resumos/anotações
// das aulas, no período configurado. Dúvidas e resumos têm teto, para
// ninguém subir só mandando texto. Dia ativo = entrou, ganhou XP, fez prova
// ou assistiu aula naquele dia.

const q = async (sql, replacements = {}) => (await sequelize.query(sql, { replacements }))[0];

export const pontuar = (l, p) => {
  const duvidas = Math.min(l.duvidas, p.limiteDuvidas);
  const resumos = Math.min(l.resumos, p.limiteResumos);
  const partes = {
    aulas: Math.round(l.minutos * p.pontosPorMinutoAula),
    participacao: Math.round(l.diasAtivos * p.pontosPorDiaAtivo),
    provas: Math.round(l.provas * p.pontosPorProva + l.aprovacoes * p.pontosPorAprovacao + l.acertos * p.pontosPorAcerto),
    duvidas: Math.round(duvidas * p.pontosPorDuvida),
    resumos: Math.round(resumos * p.pontosPorResumo),
  };
  return { partes, pontos: Object.values(partes).reduce((s, v) => s + v, 0) };
};

const calcular = async (mentoriaId) => {
  const p = await lerGrupo("ranking");
  const desde = new Date(Date.now() - p.periodoDias * 86_400_000);
  const linhas = await q(
    `WITH alunos AS (
       SELECT DISTINCT u.id, u.nome FROM matriculas m JOIN usuarios u ON u.id = m.usuario_id
        WHERE m.mentoria_id = :id AND m.status = 'ativa' AND u.status = 'ativo' AND u.papel = 'ALUNO'
     ),
     videos AS (
       SELECT DISTINCT a.id AS aula_id, a.video_id FROM aulas a JOIN recurso_vinculos rv ON rv.recurso_id = a.recurso_id
        WHERE rv.mentoria_id = :id AND a.video_id IS NOT NULL
     )
     SELECT al.id, al.nome,
       COALESCE((SELECT SUM(vp.segundos_assistidos) FROM video_progresso vp
                  WHERE vp.usuario_id = al.id AND vp.updated_at >= :desde AND vp.video_id IN (SELECT video_id FROM videos)), 0)::int / 60 AS minutos,
       (SELECT COUNT(*) FROM (
          SELECT dia FROM xp_eventos WHERE usuario_id = al.id AND dia >= :desde::date
          UNION SELECT dia FROM visitas_dia WHERE usuario_id = al.id AND dia >= :desde::date
          UNION SELECT (finalizado_em AT TIME ZONE 'America/Fortaleza')::date FROM avaliacoes WHERE usuario_id = al.id AND status = 'finalizada' AND finalizado_em >= :desde
          UNION SELECT (updated_at AT TIME ZONE 'America/Fortaleza')::date FROM video_progresso WHERE usuario_id = al.id AND segundos_assistidos > 0 AND updated_at >= :desde) d)::int AS "diasAtivos",
       COALESCE(av.provas, 0)::int AS provas, COALESCE(av.aprovacoes, 0)::int AS aprovacoes, COALESCE(av.acertos, 0)::int AS acertos,
       (SELECT COUNT(*) FROM duvidas du WHERE du.usuario_id = al.id AND du.mentoria_id = :id AND du.created_at >= :desde)::int AS duvidas,
       (SELECT COUNT(*) FROM anotacoes_aula an WHERE an.usuario_id = al.id AND an.created_at >= :desde AND LENGTH(an.texto) >= 40
          AND an.aula_id IN (SELECT aula_id FROM videos))::int AS resumos
     FROM alunos al
     LEFT JOIN (SELECT usuario_id, COUNT(*) AS provas, COUNT(*) FILTER (WHERE aprovado) AS aprovacoes, SUM(acertos) AS acertos
                  FROM avaliacoes WHERE mentoria_id = :id AND status = 'finalizada' AND finalizado_em >= :desde GROUP BY usuario_id) av ON av.usuario_id = al.id`,
    { id: mentoriaId, desde },
  );
  const lista = linhas
    .map((l) => ({ ...l, ...pontuar(l, p) }))
    .sort((a, b) => b.pontos - a.pontos || b.diasAtivos - a.diasAtivos || a.nome.localeCompare(b.nome));
  let posicao = 0;
  let anterior = null;
  lista.forEach((l, i) => {
    if (l.pontos !== anterior) posicao = i + 1;
    anterior = l.pontos;
    l.posicao = posicao;
  });
  return { lista, pesos: p, periodoDias: p.periodoDias, calculadoEm: new Date() };
};

export const rankingDaMentoria = (mentoriaId) => memo(`ranking:mentoria:${mentoriaId}`, 5 * 60_000, () => calcular(mentoriaId));

const PARTICULAS = new Set(["da", "de", "do", "das", "dos", "e"]);
const nomeBonito = (nome) => String(nome || "").trim().split(/\s+/).map((p, i) => (i > 0 && PARTICULAS.has(p.toLowerCase()) ? p.toLowerCase() : capitalizar(p))).join(" ");
const abreviar = (nome) => {
  const partes = nomeBonito(nome).split(" ");
  return partes.length > 1 ? `${partes[0]} ${partes[partes.length - 1][0].toUpperCase()}.` : partes[0];
};

// Visão do aluno: top 20 + a própria posição, com nomes conforme a regra de privacidade.
export const rankingParaAluno = async (mentoriaId, usuarioId) => {
  const gam = await lerGrupo("gamificacao");
  if (!gam.rankingAtivo) return { ativo: false };
  const r = await rankingDaMentoria(mentoriaId);
  const nome = (l) => (gam.rankingMostrarNomeCompleto ? nomeBonito(l.nome) : abreviar(l.nome));
  const publico = (l) => ({ posicao: l.posicao, nome: nome(l), pontos: l.pontos, partes: l.partes, eu: l.id === usuarioId });
  const eu = r.lista.find((l) => l.id === usuarioId);
  return {
    ativo: true,
    periodoDias: r.periodoDias,
    total: r.lista.length,
    top: r.lista.slice(0, 20).map(publico),
    eu: eu ? { ...publico(eu), minutos: eu.minutos, diasAtivos: eu.diasAtivos, provas: eu.provas, aprovacoes: eu.aprovacoes, duvidas: eu.duvidas, resumos: eu.resumos } : null,
    pesos: r.pesos,
  };
};
