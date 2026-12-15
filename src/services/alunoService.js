import { Op } from "sequelize";
import { sequelize } from "../database/connection.js";
import {
  Matricula, Mentoria, Recurso, RecursoVinculo, Aula, VideoProgresso, Avaliacao, Ciclo, Disciplina, Meta, Notificacao, AnotacaoAula,
} from "../models/index.js";
import { montarTrilha, matriculaAtiva, hojeISO, rotuloMeta } from "./progressaoService.js";
import { lerGrupo } from "./configuracaoService.js";
import { resumo as resumoGamificacao, darXp, verificarConquistas } from "./gamificacaoService.js";
import { erroHttp } from "../utils/http.js";

const ehEquipe = (u) => u.papel !== "ALUNO";

export const mentoriasDoAluno = async (usuarioId) => {
  const hoje = hojeISO();
  const matriculas = await Matricula.findAll({
    where: { usuarioId, status: "ativa", [Op.or]: [{ dataFim: null }, { dataFim: { [Op.gte]: hoje } }] },
    include: [{ model: Mentoria, where: { status: { [Op.ne]: "removido_legado" } }, attributes: ["id", "nome", "descricao", "imagemUrl", "imagemVerticalUrl", "banca", "cargo", "updatedAt"] }],
    order: [["createdAt", "DESC"]],
  });
  return Promise.all(
    matriculas.map(async (m) => {
      const trilha = await montarTrilha(usuarioId, m.mentoriaId);
      return {
        ...m.Mentoria.get({ plain: true }),
        matricula: { id: m.id, dataInicio: m.dataInicio, dataFim: m.dataFim },
        progresso: trilha.progresso,
        totalMetas: trilha.metas.length,
        metasConcluidas: trilha.metas.filter((x) => x.status === "concluida").length,
        proximoPasso: trilha.proximoPasso,
      };
    }),
  );
};

const ultimaAula = async (usuarioId) => {
  const ultimo = await VideoProgresso.findOne({ where: { usuarioId, concluida: false, percentual: { [Op.gt]: 0 } }, order: [["updatedAt", "DESC"]] })
    || (await VideoProgresso.findOne({ where: { usuarioId }, order: [["updatedAt", "DESC"]] }));
  if (!ultimo) return null;
  const aula = await Aula.findOne({ where: { videoId: ultimo.videoId, status: "ativo" }, include: [{ model: Recurso, attributes: ["id", "titulo", "tipo"] }] });
  if (!aula) return null;
  return { aulaId: aula.id, titulo: aula.titulo, recurso: aula.Recurso?.titulo, percentual: ultimo.percentual, posicaoSegundos: ultimo.posicaoSegundos, atualizadoEm: ultimo.updatedAt };
};

const desempenhoRecente = async (usuarioId, dias = 30) => {
  const [linhas] = await sequelize.query(
    `SELECT COUNT(*) FILTER (WHERE aq.resposta_aluno IS NOT NULL)::int AS respondidas,
            COUNT(*) FILTER (WHERE aq.acertou)::int AS acertos
       FROM avaliacao_questoes aq JOIN avaliacoes a ON a.id = aq.avaliacao_id
      WHERE aq.usuario_id = :usuarioId AND a.status = 'finalizada' AND a.finalizado_em >= now() - (:dias || ' days')::interval`,
    { replacements: { usuarioId, dias: String(dias) } },
  );
  const { respondidas, acertos } = linhas[0];
  return { dias, respondidas, acertos, aproveitamento: respondidas ? Math.round((acertos / respondidas) * 100) : null };
};

// Conteúdos com mais erros (mínimo de respostas para não recomendar por acaso).
export const pontosFracos = async (usuarioId, limite = 5) => {
  const [linhas] = await sequelize.query(
    `SELECT c.id, c.nome, d.nome AS disciplina,
            COUNT(*)::int AS respondidas, COUNT(*) FILTER (WHERE aq.acertou)::int AS acertos
       FROM avaliacao_questoes aq
       JOIN questoes q ON q.id = aq.questao_id
       JOIN conteudos c ON c.id = q.conteudo_id
       LEFT JOIN disciplinas d ON d.id = q.disciplina_id
      WHERE aq.usuario_id = :usuarioId AND aq.resposta_aluno IS NOT NULL
      GROUP BY c.id, c.nome, d.nome
     HAVING COUNT(*) >= 8
      ORDER BY (COUNT(*) FILTER (WHERE aq.acertou))::float / COUNT(*) ASC, COUNT(*) DESC
      LIMIT :limite`,
    { replacements: { usuarioId, limite } },
  );
  return linhas.map((l) => ({ ...l, aproveitamento: Math.round((l.acertos / l.respondidas) * 100) }));
};

export const painelInicial = async (usuario) => {
  const [mentorias, aula, desempenho, gamificacao, fracos, naoLidas, ultimasAvaliacoes] = await Promise.all([
    mentoriasDoAluno(usuario.id),
    ultimaAula(usuario.id),
    desempenhoRecente(usuario.id),
    resumoGamificacao(usuario.id),
    pontosFracos(usuario.id, 3),
    Notificacao.count({ where: { usuarioId: usuario.id, lidaEm: null } }),
    Avaliacao.findAll({
      where: { usuarioId: usuario.id, status: "finalizada" },
      order: [["finalizadoEm", "DESC"]],
      limit: 5,
      attributes: ["id", "percentual", "aprovado", "finalizadoEm", "acertos", "totalQuestoes"],
      include: [{ model: Ciclo, attributes: ["id", "titulo", "tipo"], include: [{ model: Disciplina, attributes: ["nome"] }] }],
    }),
  ]);
  const totalCiclos = mentorias.reduce((s, m) => s + m.progresso.total, 0);
  const aprovados = mentorias.reduce((s, m) => s + m.progresso.aprovados, 0);
  const proximo = mentorias.find((m) => m.proximoPasso);
  return {
    usuario: { nome: usuario.nome },
    progressoGeral: { total: totalCiclos, aprovados, percentual: totalCiclos ? Math.round((aprovados / totalCiclos) * 100) : 0 },
    continuar: proximo ? { mentoriaId: proximo.id, mentoria: proximo.nome, ...proximo.proximoPasso } : null,
    ultimaAula: aula,
    mentorias,
    desempenho,
    gamificacao,
    pontosFracos: fracos,
    notificacoesNaoLidas: naoLidas,
    ultimasAvaliacoes: ultimasAvaliacoes.map((a) => ({
      id: a.id, percentual: Number(a.percentual), aprovado: a.aprovado, finalizadoEm: a.finalizadoEm, acertos: a.acertos, total: a.totalQuestoes,
      titulo: a.Ciclo?.titulo, disciplina: a.Ciclo?.Disciplina?.nome, tipo: a.Ciclo?.tipo,
    })),
  };
};

// ------------------------------------------------------------- videoaulas

// Aulas que o usuário pode ver: ligadas a mentorias em que tem matrícula ativa
// (no sistema antigo qualquer aluno logado abria a aula de qualquer mentoria).
// Ids das mentorias com matrícula ativa (consulta leve; a trilha completa é cara
// e era montada a cada batida de progresso do vídeo).
export const mentoriaIdsAtivas = async (usuarioId) => {
  const hoje = hojeISO();
  const linhas = await Matricula.findAll({
    where: { usuarioId, status: "ativa", [Op.or]: [{ dataFim: null }, { dataFim: { [Op.gte]: hoje } }] },
    attributes: ["mentoriaId"],
    raw: true,
  });
  return [...new Set(linhas.map((l) => l.mentoriaId))];
};

const recursosPermitidos = async (usuario, filtro = {}) => {
  const where = { ...filtro };
  if (!ehEquipe(usuario)) {
    const ids = await mentoriaIdsAtivas(usuario.id);
    where[Op.or] = [{ mentoriaId: ids.length ? ids : [0] }, { mentoriaId: null }];
  }
  return RecursoVinculo.findAll({ where, raw: true });
};

export const aulasDaEtapa = async (usuario, { mentoriaId, metaId, disciplinaId }) => {
  if (!ehEquipe(usuario) && !(await matriculaAtiva(usuario.id, mentoriaId))) throw erroHttp(403, "Você não tem matrícula ativa nesta mentoria.");
  const filtro = { mentoriaId };
  if (metaId) filtro.metaId = metaId;
  if (disciplinaId) filtro.disciplinaId = disciplinaId;
  const vinculos = await RecursoVinculo.findAll({ where: filtro, raw: true });
  return listarRecursos(usuario.id, [...new Set(vinculos.map((v) => v.recursoId))], "meta");
};

export const aulasGravadas = async (usuario) => {
  const vinculos = await recursosPermitidos(usuario);
  return listarRecursos(usuario.id, [...new Set(vinculos.map((v) => v.recursoId))], "aula_gravada");
};

const listarRecursos = async (usuarioId, recursoIds, tipo) => {
  if (!recursoIds.length) return [];
  const recursos = await Recurso.findAll({
    where: { id: recursoIds, tipo, status: "ativo" },
    include: [{ model: Aula, where: { status: "ativo" }, required: false }],
    order: [["ordem", "ASC"], ["id", "DESC"], [Aula, "ordem", "ASC"]],
  });
  const videoIds = recursos.flatMap((r) => r.Aulas.map((a) => a.videoId)).filter(Boolean);
  const progresso = new Map((await VideoProgresso.findAll({ where: { usuarioId, videoId: videoIds }, raw: true })).map((p) => [p.videoId, p]));
  return recursos.map((r) => ({
    id: r.id,
    titulo: r.titulo,
    tipo: r.tipo,
    duracao: r.duracao,
    materiais: r.materiais,
    aulas: r.Aulas.map((a) => {
      const p = progresso.get(a.videoId);
      return { id: a.id, titulo: a.titulo, descricao: a.descricao, ordem: a.ordem, materiais: a.materiais, percentual: p?.percentual || 0, concluida: Boolean(p?.concluida), posicaoSegundos: p?.posicaoSegundos || 0 };
    }),
  }));
};

export const obterAula = async (usuario, aulaId) => {
  const aula = await Aula.findByPk(aulaId, { include: [{ model: Recurso, include: [{ model: RecursoVinculo, as: "vinculos" }] }] });
  if (!aula || aula.status !== "ativo" || aula.Recurso?.status !== "ativo") throw erroHttp(404, "Aula não encontrada.");
  if (!ehEquipe(usuario)) {
    const permitidas = new Set(await mentoriaIdsAtivas(usuario.id));
    const ok = aula.Recurso.vinculos.some((v) => v.mentoriaId === null || permitidas.has(v.mentoriaId));
    if (!ok) throw erroHttp(403, "Esta aula não faz parte das suas mentorias.");
  }
  const [progresso, irmas, plataforma] = await Promise.all([
    VideoProgresso.findOne({ where: { usuarioId: usuario.id, videoId: aula.videoId } }),
    Aula.findAll({ where: { recursoId: aula.recursoId, status: "ativo" }, attributes: ["id", "titulo", "ordem"], order: [["ordem", "ASC"]] }),
    lerGrupo("plataforma"),
  ]);
  const i = irmas.findIndex((a) => a.id === aula.id);
  return {
    id: aula.id,
    titulo: aula.titulo,
    descricao: aula.descricao,
    provedor: aula.provedor,
    videoId: aula.videoId,
    materiais: [...(aula.materiais || []), ...(aula.Recurso.materiais || [])],
    recurso: { id: aula.Recurso.id, titulo: aula.Recurso.titulo },
    anterior: irmas[i - 1] ? { id: irmas[i - 1].id, titulo: irmas[i - 1].titulo } : null,
    proxima: irmas[i + 1] ? { id: irmas[i + 1].id, titulo: irmas[i + 1].titulo } : null,
    lista: irmas.map((a) => ({ id: a.id, titulo: a.titulo })),
    duracaoSegundos: aula.duracaoSegundos || null,
    progresso: { percentual: progresso?.percentual || 0, posicaoSegundos: progresso?.posicaoSegundos || 0, concluida: Boolean(progresso?.concluida) },
    marcaDagua: plataforma.marcaDaguaVideo ? marcaDagua(usuario) : null,
  };
};

// Identificação parcial (e-mail mascarado + id) desenhada sobre o vídeo.
const marcaDagua = (usuario) => {
  const [nome, dominio] = String(usuario.email).split("@");
  return `${nome.slice(0, 2)}***@${dominio} · #${usuario.id}`;
};

// O tempo assistido só cresce no ritmo do relógio do servidor: o cliente manda
// "assisti mais N segundos", e N é limitado ao tempo passado desde o último
// envio (o antigo aceitava qualquer percentual enviado pelo navegador).
export const registrarProgressoVideo = async (usuario, aulaId, { posicaoSegundos, duracaoSegundos, segundosAssistidos }) => {
  const aula = await obterAula(usuario, aulaId);
  if (!aula.videoId) throw erroHttp(409, "Aula sem vídeo.");
  const config = await lerGrupo("progressao");
  const informada = Math.max(0, Math.min(Number(duracaoSegundos) || 0, 6 * 3600));
  // Duração: a maior já informada para este vídeo (por qualquer aluno) vale.
  // Assim ninguém "encurta" a aula para concluir em segundos.
  const duracao = Math.max(informada, aula.duracaoSegundos || 0);
  if (informada > (aula.duracaoSegundos || 0)) await Aula.update({ duracaoSegundos: informada }, { where: { videoId: aula.videoId, [Op.or]: [{ duracaoSegundos: null }, { duracaoSegundos: { [Op.lt]: informada } }] } });
  const posicao = Math.max(0, Math.min(Number(posicaoSegundos) || 0, duracao || 6 * 3600));
  const [registro, criado] = await VideoProgresso.findOrCreate({ where: { usuarioId: usuario.id, videoId: aula.videoId }, defaults: { usuarioId: usuario.id, videoId: aula.videoId } });
  // Só conta o tempo real desde a última batida (a primeira apenas registra).
  const decorrido = criado ? 0 : Math.ceil((Date.now() - registro.updatedAt.getTime()) / 1000) + 2;
  // Até 2x (vídeo acelerado).
  const incremento = Math.max(0, Math.min(Number(segundosAssistidos) || 0, decorrido * 2, 120));
  const dur = Math.max(registro.duracaoSegundos, duracao);
  // Rever a aula não soma além da duração (o ranking usa esse tempo).
  const assistidos = dur ? Math.min(registro.segundosAssistidos + incremento, dur) : registro.segundosAssistidos + incremento;
  const percentual = dur ? Math.min(100, Math.round((assistidos / dur) * 100)) : 0;
  const concluiuAgora = !registro.concluida && percentual >= config.percentualVideoConcluido;
  await registro.update({ segundosAssistidos: assistidos, posicaoSegundos: posicao, duracaoSegundos: dur, percentual: Math.max(registro.percentual, percentual), concluida: registro.concluida || concluiuAgora });
  let conquistas = [];
  if (concluiuAgora) {
    const gam = await lerGrupo("gamificacao");
    await darXp({ usuarioId: usuario.id, tipo: "aula", pontos: gam.xpAulaConcluida, referencia: `aula:${aula.videoId}` });
    conquistas = await verificarConquistas(usuario.id, { forcar: true });
  }
  return { percentual: Math.max(registro.percentual, percentual), concluida: registro.concluida, concluiuAgora, conquistas };
};

export const marcarAulaConcluida = async (usuario, aulaId) => {
  const aula = await obterAula(usuario, aulaId);
  if (!aula.videoId) throw erroHttp(409, "Esta aula ainda não tem vídeo.");
  const [registro] = await VideoProgresso.findOrCreate({ where: { usuarioId: usuario.id, videoId: aula.videoId }, defaults: { usuarioId: usuario.id, videoId: aula.videoId } });
  const config = await lerGrupo("progressao");
  // "Marcar como concluída" só vale depois de assistir boa parte (senão vira atalho).
  if (registro.percentual < Math.min(50, config.percentualVideoConcluido)) throw erroHttp(409, "Assista pelo menos metade da aula antes de marcar como concluída.");
  await registro.update({ concluida: true, percentual: Math.max(registro.percentual, config.percentualVideoConcluido) });
  const gam = await lerGrupo("gamificacao");
  await darXp({ usuarioId: usuario.id, tipo: "aula", pontos: gam.xpAulaConcluida, referencia: `aula:${aula.videoId}` });
  return { concluida: true };
};

export const anotacoes = {
  listar: (usuarioId, aulaId) => AnotacaoAula.findAll({ where: { usuarioId, aulaId }, order: [["segundo", "ASC"], ["createdAt", "ASC"]] }),
  criar: async (usuario, aulaId, { texto, segundo }) => {
    await obterAula(usuario, aulaId);
    const t = String(texto || "").trim();
    if (!t) throw erroHttp(422, "Escreva a anotação.");
    return AnotacaoAula.create({ usuarioId: usuario.id, aulaId, texto: t.slice(0, 5000), segundo: Number.isFinite(Number(segundo)) ? Math.max(0, Math.floor(segundo)) : null });
  },
  excluir: async (usuarioId, id) => {
    const qtd = await AnotacaoAula.destroy({ where: { id, usuarioId } });
    if (!qtd) throw erroHttp(404, "Anotação não encontrada.");
  },
};

// ------------------------------------------------------------- desempenho

export const desempenho = async (usuarioId) => {
  const [porDisciplina] = await sequelize.query(
    `SELECT d.id, d.nome, d.cor, COUNT(*)::int AS respondidas, COUNT(*) FILTER (WHERE aq.acertou)::int AS acertos
       FROM avaliacao_questoes aq JOIN questoes q ON q.id = aq.questao_id JOIN disciplinas d ON d.id = q.disciplina_id
      WHERE aq.usuario_id = :usuarioId AND aq.resposta_aluno IS NOT NULL
      GROUP BY d.id, d.nome, d.cor ORDER BY respondidas DESC`,
    { replacements: { usuarioId } },
  );
  const [porSemana] = await sequelize.query(
    `SELECT to_char(date_trunc('week', a.finalizado_em AT TIME ZONE 'America/Fortaleza'), 'YYYY-MM-DD') AS semana,
            SUM(a.acertos)::int AS acertos, SUM(a.total_questoes)::int AS total, COUNT(*)::int AS avaliacoes
       FROM avaliacoes a
      WHERE a.usuario_id = :usuarioId AND a.status = 'finalizada' AND a.finalizado_em >= now() - interval '12 weeks'
      GROUP BY 1 ORDER BY 1`,
    { replacements: { usuarioId } },
  );
  const historico = await Avaliacao.findAll({
    where: { usuarioId, status: "finalizada" },
    order: [["finalizadoEm", "DESC"]],
    limit: 30,
    attributes: ["id", "percentual", "aprovado", "acertos", "totalQuestoes", "finalizadoEm", "tentativaNumero", "origem"],
    include: [{ model: Ciclo, attributes: ["id", "titulo", "tipo"], include: [{ model: Disciplina, attributes: ["nome"] }, { model: Meta, attributes: ["numero", "titulo", "ordem"] }] }],
  });
  const totais = porDisciplina.reduce((s, d) => ({ respondidas: s.respondidas + d.respondidas, acertos: s.acertos + d.acertos }), { respondidas: 0, acertos: 0 });
  return {
    geral: { ...totais, aproveitamento: totais.respondidas ? Math.round((totais.acertos / totais.respondidas) * 100) : null },
    porDisciplina: porDisciplina.map((d) => ({ ...d, aproveitamento: Math.round((d.acertos / d.respondidas) * 100) })),
    evolucao: porSemana.map((s) => ({ semana: s.semana, aproveitamento: s.total ? Math.round((s.acertos / s.total) * 100) : 0, avaliacoes: s.avaliacoes })),
    pontosFracos: await pontosFracos(usuarioId, 8),
    historico: historico.map((a) => ({
      id: a.id, percentual: Number(a.percentual), aprovado: a.aprovado, acertos: a.acertos, total: a.totalQuestoes, finalizadoEm: a.finalizadoEm, tentativa: a.tentativaNumero,
      titulo: a.Ciclo?.titulo, disciplina: a.Ciclo?.Disciplina?.nome, meta: a.Ciclo?.Meta ? rotuloMeta(a.Ciclo.Meta) : null, tipo: a.Ciclo?.tipo,
    })),
  };
};
