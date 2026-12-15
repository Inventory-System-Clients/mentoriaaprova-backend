import { z } from "zod";
import { Op } from "sequelize";
import { sequelize } from "../database/connection.js";
import { Mentoria, Meta, Ciclo, CicloConteudo, Disciplina, Conteudo, Aula, AulaAoVivo, Recurso, RecursoVinculo } from "../models/index.js";
import { TIPOS_CICLO } from "../models/pedagogico.js";
import { rotuloMeta } from "./progressaoService.js";
import { erroHttp } from "../utils/http.js";
import { memo } from "../utils/cache.js";
import { idYoutube } from "../utils/youtube.js";

// Painel de uma mentoria: apresentação (vídeo + dúvidas frequentes), estrutura
// (metas, etapas e revisões), videoaulas, aulas ao vivo e desempenho da turma.

const q = async (sql, replacements = {}) => (await sequelize.query(sql, { replacements }))[0];
const INICIO_IDS_NOVOS = 10_000_000;
const dadosInvalidos = (r, mensagem = "Confira os campos destacados.") => erroHttp(422, mensagem, r.error.flatten().fieldErrors);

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
       (SELECT COUNT(DISTINCT a.id) FROM recurso_vinculos v JOIN aulas a ON a.recurso_id = v.recurso_id JOIN recursos r ON r.id = v.recurso_id
         WHERE v.mentoria_id = :id AND a.status NOT IN ('removido_legado','removida') AND r.status NOT IN ('removido_legado','removido'))::int AS videoaulas,
       (SELECT COUNT(*) FROM aulas_ao_vivo WHERE mentoria_id = :id AND status = 'ativo')::int AS "aoVivo"`,
    { id },
  );
  return {
    id: m.id, nome: m.nome, descricao: m.descricao, banca: m.banca, cargo: m.cargo, imagemUrl: m.imagemUrl, status: m.status,
    regras: m.regras, videoApresentacao: m.videoApresentacao, faq: m.faq || [], contagem,
    criadaNoPainel: m.id >= INICIO_IDS_NOVOS,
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
    q(`SELECT id, numero, ordem, titulo, descricao, status FROM metas WHERE mentoria_id = :id AND status NOT IN ('removido_legado','inativa') ORDER BY ordem, numero, id`, { id }),
    q(
      `SELECT c.id, c.meta_id AS "metaId", c.tipo, c.titulo, c.questoes_previstas AS questoes, c.percentual_minimo AS "percentualMinimo",
              d.id AS "disciplinaId", d.nome AS disciplina, d.cor, co.nome AS conteudo,
              COALESCE((SELECT json_agg(json_build_object('id', cc.conteudo_id, 'nome', cn.nome) ORDER BY cc.ordem, cc.id)
                          FROM ciclo_conteudos cc LEFT JOIN conteudos cn ON cn.id = cc.conteudo_id WHERE cc.ciclo_id = c.id), '[]') AS conteudos,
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
  const lista = metas.map((m) => ({ id: m.id, numero: m.numero, titulo: rotuloMeta(m), tituloProprio: m.titulo || "", descricao: m.descricao || "", ciclos: porMeta.get(m.id) }));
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
    .filter((r) => !["removido_legado", "removido"].includes(r.status))
    .sort((a, b) => (a.tipo === "aula_gravada") - (b.tipo === "aula_gravada") || posicaoRecurso(a.id) - posicaoRecurso(b.id) || a.ordem - b.ordem || a.id - b.id)
    .map((r) => ({
      id: r.id,
      titulo: r.titulo,
      tipo: r.tipo,
      status: r.status,
      metas: [...new Set(vinculos.filter((v) => v.recursoId === r.id && v.metaId).map((v) => nomeMeta.get(v.metaId)).filter(Boolean))],
      metaId: vinculos.find((v) => v.recursoId === r.id)?.metaId || null,
      disciplinaId: vinculos.find((v) => v.recursoId === r.id)?.disciplinaId || null,
      aulas: r.Aulas.filter((a) => !["removido_legado", "removida"].includes(a.status)).map((a) => ({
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

// ============================================================ edição da mentoria
// Tudo o que é criado aqui ganha id novo (>= 10 milhões; aulas >= 1 bilhão) e
// nunca é tocado pela sincronização. O que veio do sistema antigo e é alterado
// aqui ganha a marca "editado no painel" e também deixa de ser sobrescrito.

const textoOpcional = (max) => z.string().trim().max(max).nullable().optional().transform((v) => v || null);
const STATUS_MENTORIA = ["ativa", "rascunho", "inativa"];

const esquemaMentoria = z.object({
  nome: z.string().trim().min(3, "Informe o nome da mentoria.").max(255),
  descricao: z.string().trim().max(10_000).nullable().optional().transform((v) => v || null),
  banca: textoOpcional(255),
  cargo: textoOpcional(255),
  imagemUrl: textoOpcional(500).refine((v) => !v || /^https:\/\//i.test(v), "O link da imagem deve começar com https://"),
  status: z.enum(STATUS_MENTORIA).optional(),
});

export const criarMentoria = async (dados) => {
  const r = esquemaMentoria.safeParse(dados || {});
  if (!r.success) throw dadosInvalidos(r);
  // Nasce como rascunho: aparece para venda só quando a equipe publicar.
  return Mentoria.create({ ...r.data, status: r.data.status || "rascunho", tipo: "completa", regras: {}, faq: [], editadaPainel: true });
};

export const editarMentoria = async (id, dados) => {
  const m = await carregar(id);
  const r = esquemaMentoria.partial().safeParse(dados || {});
  if (!r.success) throw dadosInvalidos(r);
  const mudancas = Object.fromEntries(Object.entries(r.data).filter(([, v]) => v !== undefined));
  const antes = Object.fromEntries(Object.keys(mudancas).map((k) => [k, m[k]]));
  await m.update({ ...mudancas, editadaPainel: true });
  return { mentoria: m, antes };
};

// Grava a nova ordem (1, 2, 3...) dos ids informados, todos do mesmo grupo.
const ordenar = async (Model, ids, where, campoEditado) => {
  const lista = z.array(z.number().int().positive()).min(1).max(500).safeParse(ids);
  if (!lista.success || new Set(lista.data).size !== lista.data.length) throw erroHttp(422, "Ordem inválida.");
  const existentes = await Model.count({ where: { ...where, id: lista.data } });
  if (existentes !== lista.data.length) throw erroHttp(422, "A lista tem itens que não pertencem a este grupo.");
  await sequelize.transaction(async (transaction) => {
    for (const [i, itemId] of lista.data.entries()) await Model.update({ ordem: i + 1, [campoEditado]: true }, { where: { id: itemId }, transaction });
  });
};

const proximaOrdem = async (Model, where) => (Number(await Model.max("ordem", { where })) || 0) + 1;

// ----------------------------------------------------------------- metas
const esquemaMeta = z.object({
  titulo: z.string().trim().min(1, "Informe o título da meta.").max(255),
  descricao: z.string().trim().max(5000).nullable().optional().transform((v) => v || null),
});

const metaDaMentoria = async (mentoriaId, metaId) => {
  const meta = await Meta.findOne({ where: { id: metaId, mentoriaId, status: { [Op.notIn]: ["removido_legado", "inativa"] } } });
  if (!meta) throw erroHttp(404, "Meta não encontrada nesta mentoria.");
  return meta;
};

export const metas = {
  criar: async (mentoriaId, dados) => {
    await carregar(mentoriaId);
    const r = esquemaMeta.safeParse(dados || {});
    if (!r.success) throw dadosInvalidos(r);
    const ativas = { mentoriaId, status: { [Op.notIn]: ["removido_legado", "inativa"] } };
    return Meta.create({
      mentoriaId, ...r.data, status: "ativa", editadaPainel: true,
      numero: (Number(await Meta.max("numero", { where: ativas })) || 0) + 1,
      ordem: await proximaOrdem(Meta, ativas),
    });
  },
  editar: async (mentoriaId, metaId, dados) => {
    const meta = await metaDaMentoria(mentoriaId, metaId);
    const r = esquemaMeta.partial().safeParse(dados || {});
    if (!r.success) throw dadosInvalidos(r);
    const antes = { titulo: meta.titulo, descricao: meta.descricao };
    await meta.update({ ...Object.fromEntries(Object.entries(r.data).filter(([, v]) => v !== undefined)), editadaPainel: true });
    return { meta, antes };
  },
  // Sai da trilha com as etapas dela; provas e progresso ficam guardados.
  remover: async (mentoriaId, metaId) => {
    const meta = await metaDaMentoria(mentoriaId, metaId);
    await sequelize.transaction(async (transaction) => {
      await meta.update({ status: "inativa", editadaPainel: true }, { transaction });
      await Ciclo.update({ status: "arquivado", editadoPainel: true }, { where: { metaId: meta.id, status: "ativo" }, transaction });
    });
    return meta;
  },
  ordenar: async (mentoriaId, ids) => {
    await carregar(mentoriaId);
    await ordenar(Meta, ids, { mentoriaId, status: { [Op.notIn]: ["removido_legado", "inativa"] } }, "editadaPainel");
  },
};

// --------------------------------------------------- etapas (ciclos)
// Na edição só muda o que veio (sem valores padrão, senão apagaria tipo e conteúdos).
const camposEtapa = {
  disciplinaId: z.coerce.number().int().positive("Escolha a disciplina."),
  tipo: z.enum(TIPOS_CICLO),
  titulo: textoOpcional(255),
  questoesPrevistas: z.coerce.number().int().min(1, "Mínimo de 1 questão.").max(200, "Máximo de 200 questões."),
  conteudoIds: z.array(z.coerce.number().int().positive()).max(40),
};
const esquemaEtapa = z.object({
  ...camposEtapa,
  metaId: z.coerce.number().int().positive(),
  tipo: camposEtapa.tipo.default("conteudo"),
  conteudoIds: camposEtapa.conteudoIds.default([]),
});
const esquemaEdicaoEtapa = z.object(camposEtapa).partial();

// Quantas questões com gabarito o banco tem para a disciplina/conteúdos escolhidos.
const questoesDisponiveis = async (disciplinaId, conteudoIds) => {
  const [l] = await q(
    `SELECT COUNT(*)::int AS n FROM questoes WHERE status = 'ativa' AND resposta_correta IS NOT NULL
        AND ${conteudoIds.length ? "conteudo_id IN (:conteudoIds)" : "disciplina_id = :disciplinaId"}`,
    { disciplinaId, conteudoIds },
  );
  return l.n;
};

const validarDisciplinaConteudos = async (disciplinaId, conteudoIds) => {
  const disciplina = await Disciplina.findOne({ where: { id: disciplinaId, status: { [Op.ne]: "removido_legado" } } });
  if (!disciplina) throw erroHttp(422, "Disciplina não encontrada.");
  if (conteudoIds.length && (await Conteudo.count({ where: { id: conteudoIds, status: { [Op.ne]: "removido_legado" } } })) !== new Set(conteudoIds).size) {
    throw erroHttp(422, "Algum conteúdo escolhido não existe mais.");
  }
  const n = await questoesDisponiveis(disciplinaId, conteudoIds);
  if (!n) throw erroHttp(422, "O banco ainda não tem questões para essa disciplina/conteúdos. Escolha outros conteúdos.");
  return n;
};

const gravarConteudos = async (cicloId, disciplinaId, conteudoIds, transaction) => {
  await CicloConteudo.destroy({ where: { cicloId }, transaction });
  const unicos = [...new Set(conteudoIds)];
  if (unicos.length) await CicloConteudo.bulkCreate(unicos.map((conteudoId, i) => ({ cicloId, conteudoId, disciplinaId, quantidadeQuestoes: 0, ordem: i + 1 })), { transaction });
};

const etapaDaMentoria = async (mentoriaId, cicloId) => {
  const ciclo = await Ciclo.findOne({ where: { id: cicloId, mentoriaId, status: "ativo" } });
  if (!ciclo) throw erroHttp(404, "Etapa não encontrada nesta mentoria.");
  return ciclo;
};

export const etapas = {
  criar: async (mentoriaId, dados) => {
    const r = esquemaEtapa.safeParse(dados || {});
    if (!r.success) throw dadosInvalidos(r);
    const meta = await metaDaMentoria(mentoriaId, r.data.metaId);
    const questoes = await validarDisciplinaConteudos(r.data.disciplinaId, r.data.conteudoIds);
    const ciclo = await sequelize.transaction(async (transaction) => {
      const c = await Ciclo.create({
        mentoriaId, metaId: meta.id, disciplinaId: r.data.disciplinaId, conteudoId: r.data.conteudoIds[0] || null, tipo: r.data.tipo,
        titulo: r.data.titulo, questoesPrevistas: r.data.questoesPrevistas, status: "ativo", editadoPainel: true,
        ordem: await proximaOrdem(Ciclo, { metaId: meta.id, status: "ativo" }),
      }, { transaction });
      await gravarConteudos(c.id, r.data.disciplinaId, r.data.conteudoIds, transaction);
      return c;
    });
    return { ciclo, questoesDisponiveis: questoes };
  },
  editar: async (mentoriaId, cicloId, dados) => {
    const ciclo = await etapaDaMentoria(mentoriaId, cicloId);
    const r = esquemaEdicaoEtapa.safeParse(dados || {});
    if (!r.success) throw dadosInvalidos(r);
    const d = r.data;
    const disciplinaId = d.disciplinaId ?? ciclo.disciplinaId;
    const atuais = (await CicloConteudo.findAll({ where: { cicloId: ciclo.id }, attributes: ["conteudoId"], raw: true })).map((c) => c.conteudoId);
    const conteudoIds = d.conteudoIds ?? (d.disciplinaId && d.disciplinaId !== ciclo.disciplinaId ? [] : atuais);
    const trocouQuestoes = d.disciplinaId !== undefined || d.conteudoIds !== undefined;
    if (trocouQuestoes) await validarDisciplinaConteudos(disciplinaId, conteudoIds);
    const antes = { titulo: ciclo.titulo, tipo: ciclo.tipo, disciplinaId: ciclo.disciplinaId, questoesPrevistas: ciclo.questoesPrevistas, conteudoIds: atuais };
    await sequelize.transaction(async (transaction) => {
      await ciclo.update({
        ...(d.titulo !== undefined ? { titulo: d.titulo } : {}),
        ...(d.tipo !== undefined ? { tipo: d.tipo } : {}),
        ...(d.questoesPrevistas !== undefined ? { questoesPrevistas: d.questoesPrevistas } : {}),
        ...(trocouQuestoes ? { disciplinaId, conteudoId: conteudoIds[0] || null } : {}),
        editadoPainel: true,
      }, { transaction });
      if (trocouQuestoes) await gravarConteudos(ciclo.id, disciplinaId, conteudoIds, transaction);
    });
    return { ciclo, antes };
  },
  // Arquiva: some da trilha; provas feitas e aprovações continuam no histórico.
  remover: async (mentoriaId, cicloId) => {
    const ciclo = await etapaDaMentoria(mentoriaId, cicloId);
    await ciclo.update({ status: "arquivado", editadoPainel: true });
    return ciclo;
  },
  ordenar: async (mentoriaId, metaId, ids) => {
    await metaDaMentoria(mentoriaId, metaId);
    await ordenar(Ciclo, ids, { mentoriaId, metaId, status: "ativo" }, "editadoPainel");
  },
};

// Disciplinas e conteúdos do banco de questões, para montar as etapas.
export const catalogo = {
  disciplinas: () => memo("admin:catalogo:disciplinas", 5 * 60_000, () => q(
    `SELECT d.id, d.nome, d.cor, COALESCE(n.questoes, 0)::int AS questoes
       FROM disciplinas d
       LEFT JOIN (SELECT disciplina_id, COUNT(*) AS questoes FROM questoes WHERE status = 'ativa' AND resposta_correta IS NOT NULL GROUP BY disciplina_id) n ON n.disciplina_id = d.id
      WHERE d.status NOT IN ('removido_legado', 'inativo')
      ORDER BY (COALESCE(n.questoes, 0) > 0) DESC, d.nome`,
  )),
  conteudos: (disciplinaId) => q(
    `SELECT c.id, c.nome, COALESCE(n.questoes, 0)::int AS questoes
       FROM conteudos c
       LEFT JOIN (SELECT conteudo_id, COUNT(*) AS questoes FROM questoes WHERE status = 'ativa' AND resposta_correta IS NOT NULL GROUP BY conteudo_id) n ON n.conteudo_id = c.id
      WHERE c.status NOT IN ('removido_legado', 'inativo')
        AND (c.disciplina_principal_id = :disciplinaId
             OR EXISTS (SELECT 1 FROM disciplina_conteudos dc WHERE dc.conteudo_id = c.id AND dc.disciplina_id = :disciplinaId AND dc.status <> 'removido_legado')
             OR EXISTS (SELECT 1 FROM questoes qq WHERE qq.conteudo_id = c.id AND qq.disciplina_id = :disciplinaId))
      ORDER BY (COALESCE(n.questoes, 0) > 0) DESC, c.nome`,
    { disciplinaId },
  ),
};

// ------------------------------------------------------- videoaulas (grupos)
const esquemaGrupo = z.object({
  titulo: z.string().trim().min(1, "Informe o nome do grupo de aulas.").max(255),
  tipo: z.enum(["meta", "aula_gravada"]).default("meta"),
  metaId: z.coerce.number().int().positive().nullable().optional(),
  disciplinaId: z.coerce.number().int().positive().nullable().optional(),
});

const grupoDaMentoria = async (mentoriaId, recursoId) => {
  const vinculo = await RecursoVinculo.findOne({ where: { recursoId, mentoriaId } });
  const recurso = vinculo && (await Recurso.findByPk(recursoId));
  if (!recurso || ["removido_legado", "removido"].includes(recurso.status)) throw erroHttp(404, "Grupo de aulas não encontrado nesta mentoria.");
  return recurso;
};

export const grupos = {
  criar: async (mentoriaId, dados) => {
    await carregar(mentoriaId);
    const r = esquemaGrupo.safeParse(dados || {});
    if (!r.success) throw dadosInvalidos(r);
    const { titulo, tipo } = r.data;
    let metaId = null;
    let disciplinaId = null;
    // Aulas de meta aparecem na etapa da disciplina dentro daquela meta.
    if (tipo === "meta") {
      if (!r.data.metaId || !r.data.disciplinaId) throw erroHttp(422, "Escolha a meta e a disciplina em que as aulas aparecem.");
      metaId = (await metaDaMentoria(mentoriaId, r.data.metaId)).id;
      if (!(await Disciplina.findByPk(r.data.disciplinaId))) throw erroHttp(422, "Disciplina não encontrada.");
      disciplinaId = r.data.disciplinaId;
    }
    return sequelize.transaction(async (transaction) => {
      const recurso = await Recurso.create({ titulo, tipo, status: "ativo", materiais: [], editadoPainel: true, ordem: 0 }, { transaction });
      await RecursoVinculo.create({ recursoId: recurso.id, mentoriaId, metaId, disciplinaId }, { transaction });
      return recurso;
    });
  },
  editar: async (mentoriaId, recursoId, dados) => {
    const recurso = await grupoDaMentoria(mentoriaId, recursoId);
    const r = z.object({ titulo: z.string().trim().min(1).max(255).optional(), ativo: z.boolean().optional() }).safeParse(dados || {});
    if (!r.success) throw dadosInvalidos(r);
    const antes = { titulo: recurso.titulo, status: recurso.status };
    await recurso.update({
      ...(r.data.titulo !== undefined ? { titulo: r.data.titulo } : {}),
      ...(r.data.ativo !== undefined ? { status: r.data.ativo ? "ativo" : "inativo" } : {}),
      editadoPainel: true,
    });
    return { recurso, antes };
  },
  remover: async (mentoriaId, recursoId) => {
    const recurso = await grupoDaMentoria(mentoriaId, recursoId);
    await recurso.update({ status: "removido", editadoPainel: true });
    return recurso;
  },
};

// ------------------------------------------------------------ videoaulas (aulas)
export const criarAula = async (mentoriaId, recursoId, dados) => {
  const recurso = await grupoDaMentoria(mentoriaId, recursoId);
  const r = esquemaAula.extend({ titulo: z.string().trim().min(1, "Informe o título da aula.").max(255), video: z.string().max(500) }).safeParse(dados || {});
  if (!r.success) throw dadosInvalidos(r);
  const videoId = exigirVideo(r.data.video);
  if (!videoId) throw erroHttp(422, "Informe o vídeo da aula.");
  return Aula.create({
    recursoId: recurso.id, titulo: r.data.titulo, descricao: r.data.descricao?.trim() || null, provedor: "youtube", videoId,
    materiais: [], status: "ativo", editadaPainel: true,
    ordem: await proximaOrdem(Aula, { recursoId: recurso.id, status: { [Op.notIn]: ["removido_legado", "removida"] } }),
  });
};

const aulaDaMentoria = async (mentoriaId, aulaId) => {
  const aula = await Aula.findByPk(aulaId);
  if (!aula || ["removido_legado", "removida"].includes(aula.status)) throw erroHttp(404, "Aula não encontrada.");
  await grupoDaMentoria(mentoriaId, aula.recursoId);
  return aula;
};

// Some para os alunos; o progresso de quem assistiu fica guardado (pelo vídeo).
export const removerAula = async (mentoriaId, aulaId) => {
  const aula = await aulaDaMentoria(mentoriaId, aulaId);
  await aula.update({ status: "removida", editadaPainel: true });
  return aula;
};

export const ordenarAulas = async (mentoriaId, recursoId, ids) => {
  const recurso = await grupoDaMentoria(mentoriaId, recursoId);
  await ordenar(Aula, ids, { recursoId: recurso.id, status: { [Op.notIn]: ["removido_legado", "removida"] } }, "editadaPainel");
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
