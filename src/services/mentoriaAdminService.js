import { z } from "zod";
import { sequelize } from "../database/connection.js";
import { Mentoria, Aula, AulaAoVivo, Recurso, RecursoVinculo } from "../models/index.js";
import { rotuloMeta } from "./progressaoService.js";
import { erroHttp } from "../utils/http.js";
import { memo } from "../utils/cache.js";
import { idYoutube } from "../utils/youtube.js";

// Painel de uma mentoria: apresentação (vídeo + dúvidas frequentes), estrutura
// (metas, etapas e revisões), videoaulas, aulas ao vivo e desempenho da turma.

const q = async (sql, replacements = {}) => (await sequelize.query(sql, { replacements }))[0];

const exigirVideo = (valor, rotulo = "vídeo") => {
  const id = idYoutube(valor);
  if (id === undefined) throw erroHttp(422, `Link do ${rotulo} não reconhecido. Cole o link do YouTube ou o id do vídeo.`);
  return id;
};

const carregar = async (id) => {
  const m = await Mentoria.findByPk(id);
  if (!m || m.status === "removido_legado") throw erroHttp(404, "Mentoria não encontrada.");
  return m;
};

// ---------------------------------------------------------------- resumo
export const detalhe = async (id) => {
  const m = await carregar(id);
  const [contagem] = await q(
    `SELECT
       (SELECT COUNT(*) FROM matriculas WHERE mentoria_id = :id AND status = 'ativa')::int AS alunos,
       (SELECT COUNT(*) FROM metas WHERE mentoria_id = :id AND status NOT IN ('removido_legado','inativa'))::int AS metas,
       (SELECT COUNT(*) FROM ciclos WHERE mentoria_id = :id AND status = 'ativo' AND tipo = 'conteudo')::int AS etapas,
       (SELECT COUNT(*) FROM ciclos WHERE mentoria_id = :id AND status = 'ativo' AND tipo <> 'conteudo')::int AS revisoes,
       (SELECT COUNT(DISTINCT a.id) FROM recurso_vinculos v JOIN aulas a ON a.recurso_id = v.recurso_id
         WHERE v.mentoria_id = :id AND a.status NOT IN ('removido_legado'))::int AS videoaulas,
       (SELECT COUNT(*) FROM aulas_ao_vivo WHERE mentoria_id = :id AND status = 'ativo')::int AS "aoVivo"`,
    { id },
  );
  return {
    id: m.id, nome: m.nome, descricao: m.descricao, banca: m.banca, cargo: m.cargo, imagemUrl: m.imagemUrl, status: m.status,
    regras: m.regras, videoApresentacao: m.videoApresentacao, faq: m.faq || [], contagem,
  };
};

const esquemaApresentacao = z.object({
  video: z.string().max(500).nullable().optional(),
  descricao: z.string().max(10_000).nullable().optional(),
  faq: z.array(z.object({ pergunta: z.string().trim().min(1).max(500), resposta: z.string().trim().min(1).max(5000) })).max(100).optional(),
});

export const salvarApresentacao = async (id, dados) => {
  const m = await carregar(id);
  const r = esquemaApresentacao.safeParse(dados || {});
  if (!r.success) throw erroHttp(422, "Dados inválidos.", r.error.flatten().fieldErrors);
  const mudancas = {};
  if (r.data.video !== undefined) mudancas.videoApresentacao = exigirVideo(r.data.video, "vídeo de apresentação");
  if (r.data.descricao !== undefined) mudancas.descricao = r.data.descricao?.trim() || null;
  if (r.data.faq !== undefined) mudancas.faq = r.data.faq;
  await m.update(mudancas);
  return m;
};

// ------------------------------------------------- metas, etapas e revisões
export const estrutura = async (id) => {
  await carregar(id);
  const [metas, ciclos] = await Promise.all([
    q(`SELECT id, numero, ordem, titulo, status FROM metas WHERE mentoria_id = :id AND status NOT IN ('removido_legado','inativa') ORDER BY ordem, numero, id`, { id }),
    q(
      `SELECT c.id, c.meta_id AS "metaId", c.tipo, c.titulo, c.questoes_previstas AS questoes, c.percentual_minimo AS "percentualMinimo",
              d.id AS "disciplinaId", d.nome AS disciplina, d.cor, co.nome AS conteudo,
              COALESCE(p.aprovados, 0)::int AS aprovados, COALESCE(p.iniciaram, 0)::int AS iniciaram,
              COALESCE(a.provas, 0)::int AS provas, a.media, a.taxa
         FROM ciclos c
         LEFT JOIN disciplinas d ON d.id = c.disciplina_id
         LEFT JOIN conteudos co ON co.id = c.conteudo_id
         LEFT JOIN (SELECT ciclo_id, COUNT(*) FILTER (WHERE aprovado OR passado_direto) AS aprovados, COUNT(*) FILTER (WHERE tentativas_usadas > 0 OR aprovado OR passado_direto) AS iniciaram
                      FROM progresso_ciclos WHERE mentoria_id = :id GROUP BY ciclo_id) p ON p.ciclo_id = c.id
         LEFT JOIN (SELECT ciclo_id, COUNT(*) AS provas, ROUND(AVG(percentual))::int AS media, ROUND(100.0 * AVG(CASE WHEN aprovado THEN 1 ELSE 0 END))::int AS taxa
                      FROM avaliacoes WHERE mentoria_id = :id AND status = 'finalizada' GROUP BY ciclo_id) a ON a.ciclo_id = c.id
        WHERE c.mentoria_id = :id AND c.status = 'ativo'
        ORDER BY c.ordem, c.id`,
      { id },
    ),
  ]);
  const porMeta = new Map(metas.map((m) => [m.id, []]));
  const semMeta = [];
  for (const c of ciclos) (porMeta.get(c.metaId) || semMeta).push(c);
  const lista = metas.map((m) => ({ id: m.id, numero: m.numero, titulo: rotuloMeta(m), ciclos: porMeta.get(m.id) }));
  if (semMeta.length) lista.push({ id: null, numero: null, titulo: "Sem meta", ciclos: semMeta });
  return lista;
};

// ------------------------------------------------------------ videoaulas
export const videoaulas = async (id) => {
  await carregar(id);
  const vinculos = await RecursoVinculo.findAll({ where: { mentoriaId: id }, raw: true });
  if (!vinculos.length) return [];
  const metaIds = [...new Set(vinculos.map((v) => v.metaId).filter(Boolean))];
  const [recursos, metas] = await Promise.all([
    Recurso.findAll({
      where: { id: [...new Set(vinculos.map((v) => v.recursoId))] },
      include: [{ model: Aula, required: false }],
      order: [["tipo", "ASC"], ["ordem", "ASC"], ["id", "ASC"], [Aula, "ordem", "ASC"]],
    }),
    metaIds.length ? q(`SELECT id, numero, ordem, titulo FROM metas WHERE id IN (:ids)`, { ids: metaIds }) : [],
  ]);
  const nomeMeta = new Map(metas.map((m) => [m.id, rotuloMeta(m)]));
  // Posição da meta na trilha, para listar os vídeos na mesma ordem do aluno.
  const posicao = new Map([...metas].sort((a, b) => a.ordem - b.ordem || a.numero - b.numero || a.id - b.id).map((m, i) => [m.id, i]));
  const posicaoRecurso = (rid) => Math.min(...vinculos.filter((v) => v.recursoId === rid).map((v) => posicao.get(v.metaId) ?? 9999));
  const videoIds = recursos.flatMap((r) => r.Aulas.map((a) => a.videoId)).filter(Boolean);
  const vistos = videoIds.length
    ? new Map((await q(
      `SELECT v.video_id AS "videoId", COUNT(*) FILTER (WHERE v.concluida)::int AS concluiram, COUNT(*)::int AS assistiram
         FROM video_progresso v WHERE v.video_id IN (:videoIds)
          AND EXISTS (SELECT 1 FROM matriculas m WHERE m.usuario_id = v.usuario_id AND m.mentoria_id = :id)
        GROUP BY v.video_id`,
      { videoIds, id },
    )).map((l) => [l.videoId, l]))
    : new Map();
  return recursos
    .filter((r) => r.status !== "removido_legado")
    .sort((a, b) => (a.tipo === "aula_gravada") - (b.tipo === "aula_gravada") || posicaoRecurso(a.id) - posicaoRecurso(b.id) || a.ordem - b.ordem || a.id - b.id)
    .map((r) => ({
      id: r.id,
      titulo: r.titulo,
      tipo: r.tipo,
      status: r.status,
      metas: [...new Set(vinculos.filter((v) => v.recursoId === r.id && v.metaId).map((v) => nomeMeta.get(v.metaId)).filter(Boolean))],
      aulas: r.Aulas.filter((a) => a.status !== "removido_legado").map((a) => ({
        id: a.id, titulo: a.titulo, descricao: a.descricao, videoId: a.videoId, provedor: a.provedor, status: a.status, editadaPainel: a.editadaPainel,
        assistiram: vistos.get(a.videoId)?.assistiram || 0, concluiram: vistos.get(a.videoId)?.concluiram || 0,
      })),
    }));
};

const esquemaAula = z.object({
  titulo: z.string().trim().min(1).max(255).optional(),
  descricao: z.string().max(5000).nullable().optional(),
  video: z.string().max(500).optional(),
});

export const editarAula = async (aulaId, dados) => {
  const aula = await Aula.findByPk(aulaId);
  if (!aula || aula.status === "removido_legado") throw erroHttp(404, "Aula não encontrada.");
  const r = esquemaAula.safeParse(dados || {});
  if (!r.success) throw erroHttp(422, "Dados inválidos.", r.error.flatten().fieldErrors);
  const antes = { titulo: aula.titulo, videoId: aula.videoId };
  const mudancas = { editadaPainel: true };
  if (r.data.titulo !== undefined) mudancas.titulo = r.data.titulo;
  if (r.data.descricao !== undefined) mudancas.descricao = r.data.descricao?.trim() || null;
  if (r.data.video !== undefined) {
    const videoId = exigirVideo(r.data.video);
    if (!videoId) throw erroHttp(422, "Informe o vídeo da aula.");
    Object.assign(mudancas, { videoId, provedor: "youtube", status: "ativo", duracaoSegundos: videoId === aula.videoId ? aula.duracaoSegundos : null });
  }
  await aula.update(mudancas);
  return { aula, antes };
};

// ------------------------------------------------------------- ao vivo
const esquemaAoVivo = z.object({
  titulo: z.string().trim().min(1).max(255),
  descricao: z.string().max(5000).nullable().optional(),
  inicioEm: z.coerce.date(),
  linkTransmissao: z.string().trim().max(500).nullable().optional(),
  gravacao: z.string().max(500).nullable().optional(),
});

const camposAoVivo = (dados) => {
  const r = esquemaAoVivo.safeParse(dados || {});
  if (!r.success) throw erroHttp(422, "Preencha título e data da aula.", r.error.flatten().fieldErrors);
  const link = r.data.linkTransmissao?.trim() || null;
  if (link && !/^https:\/\//i.test(link)) throw erroHttp(422, "O link da transmissão deve começar com https://");
  return {
    titulo: r.data.titulo,
    descricao: r.data.descricao?.trim() || null,
    inicioEm: r.data.inicioEm,
    linkTransmissao: link,
    gravacaoVideoId: exigirVideo(r.data.gravacao, "vídeo da gravação"),
  };
};

export const aoVivo = {
  listar: async (mentoriaId) => AulaAoVivo.findAll({ where: { mentoriaId, status: "ativo" }, order: [["inicioEm", "DESC"]] }),
  criar: async (mentoriaId, dados) => {
    await carregar(mentoriaId);
    return AulaAoVivo.create({ mentoriaId, ...camposAoVivo(dados) });
  },
  editar: async (mentoriaId, aoVivoId, dados) => {
    const a = await AulaAoVivo.findOne({ where: { id: aoVivoId, mentoriaId, status: "ativo" } });
    if (!a) throw erroHttp(404, "Aula ao vivo não encontrada.");
    return a.update(camposAoVivo(dados));
  },
  remover: async (mentoriaId, aoVivoId) => {
    const a = await AulaAoVivo.findOne({ where: { id: aoVivoId, mentoriaId, status: "ativo" } });
    if (!a) throw erroHttp(404, "Aula ao vivo não encontrada.");
    // Só oculta: o registro fica para a auditoria.
    await a.update({ status: "removido" });
    return a;
  },
};

// ----------------------------------------------------------- desempenho
export const desempenho = (id) => memo(`admin:mentoria:${id}:desempenho`, 2 * 60_000, () => calcularDesempenho(id));

const calcularDesempenho = async (id) => {
  await carregar(id);
  const [[resumo], metas, alunos] = await Promise.all([
    q(
      `SELECT
         (SELECT COUNT(*) FROM matriculas WHERE mentoria_id = :id AND status = 'ativa')::int AS alunos,
         COUNT(*)::int AS provas,
         ROUND(AVG(a.percentual))::int AS media,
         ROUND(100.0 * AVG(CASE WHEN a.aprovado THEN 1 ELSE 0 END))::int AS "taxaAprovacao",
         COUNT(*) FILTER (WHERE a.finalizado_em >= NOW() - INTERVAL '30 days')::int AS "provas30d",
         COUNT(DISTINCT a.usuario_id) FILTER (WHERE a.finalizado_em >= NOW() - INTERVAL '7 days')::int AS "ativos7d"
         FROM avaliacoes a WHERE a.mentoria_id = :id AND a.status = 'finalizada'`,
      { id },
    ),
    q(
      `SELECT mt.id, mt.numero, mt.ordem, mt.titulo,
              COUNT(a.id)::int AS provas, ROUND(AVG(a.percentual))::int AS media,
              ROUND(100.0 * AVG(CASE WHEN a.aprovado THEN 1 ELSE 0 END))::int AS taxa,
              COUNT(DISTINCT a.usuario_id)::int AS alunos
         FROM metas mt
         LEFT JOIN ciclos c ON c.meta_id = mt.id AND c.status = 'ativo'
         LEFT JOIN avaliacoes a ON a.ciclo_id = c.id AND a.status = 'finalizada'
        WHERE mt.mentoria_id = :id AND mt.status NOT IN ('removido_legado','inativa')
        GROUP BY mt.id ORDER BY mt.ordem, mt.numero, mt.id`,
      { id },
    ),
    q(
      `WITH total AS (SELECT COUNT(*)::int AS n FROM ciclos WHERE mentoria_id = :id AND status = 'ativo')
       SELECT u.id, u.nome, u.email,
              COALESCE(p.aprovados, 0)::int AS aprovados, (SELECT n FROM total) AS total,
              COALESCE(a.provas, 0)::int AS provas, a.media, a.ultima
         FROM matriculas m JOIN usuarios u ON u.id = m.usuario_id
         LEFT JOIN (SELECT pc.usuario_id, COUNT(*) AS aprovados FROM progresso_ciclos pc JOIN ciclos c ON c.id = pc.ciclo_id AND c.status = 'ativo'
                     WHERE pc.mentoria_id = :id AND (pc.aprovado OR pc.passado_direto) GROUP BY pc.usuario_id) p ON p.usuario_id = u.id
         LEFT JOIN (SELECT usuario_id, COUNT(*) AS provas, ROUND(AVG(percentual))::int AS media, MAX(finalizado_em) AS ultima
                      FROM avaliacoes WHERE mentoria_id = :id AND status = 'finalizada' GROUP BY usuario_id) a ON a.usuario_id = u.id
        WHERE m.mentoria_id = :id AND m.status = 'ativa'
        ORDER BY aprovados DESC, a.media DESC NULLS LAST, u.nome`,
      { id },
    ),
  ]);
  return {
    resumo,
    metas: metas.map((m) => ({ id: m.id, titulo: rotuloMeta(m), provas: m.provas, media: m.media, taxa: m.taxa, alunos: m.alunos })),
    alunos: alunos.map((a) => ({ ...a, percentual: a.total ? Math.round((100 * a.aprovados) / a.total) : 0 })),
  };
};

// ------------------------------------------------- visão do aluno (extras)
export const extrasParaAluno = async (mentoriaId) => {
  const m = await carregar(mentoriaId);
  const vivos = await AulaAoVivo.findAll({
    where: { mentoriaId, status: "ativo" },
    attributes: ["id", "titulo", "descricao", "inicioEm", "linkTransmissao", "gravacaoVideoId"],
    order: [["inicioEm", "DESC"]],
    limit: 50,
  });
  return { videoApresentacao: m.videoApresentacao, faq: m.faq || [], aoVivo: vivos };
};
