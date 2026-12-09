import { Op } from "sequelize";
import {
  Mentoria, Meta, Ciclo, Disciplina, Conteudo, ProgressoCiclo, Matricula, Avaliacao, Aula, RecursoVinculo, VideoProgresso,
} from "../models/index.js";
import { regrasDaMentoria } from "./configuracaoService.js";
import { erroHttp } from "../utils/http.js";

// Motor de progressão (substitui as três versões concorrentes do sistema
// antigo: snippets 17, 161 e 346). Regras, todas administráveis:
//
// 1. Cada disciplina progride sozinha, meta a meta (etapas = metas em que a
//    disciplina tem ciclos, na ordem da mentoria). A 1ª etapa já nasce aberta.
// 2. Dentro de uma etapa, todos os ciclos abrem juntos.
// 3. A etapa seguinte abre quando a anterior atinge "percentualConclusaoMeta"
//    de ciclos aprovados. Um ciclo é aprovado com nota >= percentualMinimoAvaliacao
//    (no antigo, qualquer prova finalizada contava como aprovada: corrigido).
// 4. Liberação manual do admin, "passar direto" e o que já estava aberto no
//    sistema antigo (respeitarLiberacoesLegado) sempre valem.
// 5. progressaoLivre: tudo aberto.

const MOTIVO_SEM_MATRICULA = "Você não tem matrícula ativa nesta mentoria.";
const ehEquipe = (usuario) => usuario && usuario.papel !== "ALUNO";

export const hojeISO = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Fortaleza" }).format(new Date());

export const matriculaAtiva = async (usuarioId, mentoriaId) => {
  const hoje = hojeISO();
  return Matricula.findOne({
    where: {
      usuarioId,
      mentoriaId,
      status: "ativa",
      [Op.or]: [{ dataFim: null }, { dataFim: { [Op.gte]: hoje } }],
    },
  });
};

export const garantirAcesso = async (usuario, mentoriaId) => {
  if (ehEquipe(usuario)) return true;
  if (!(await matriculaAtiva(usuario.id, mentoriaId))) throw erroHttp(403, MOTIVO_SEM_MATRICULA);
  return true;
};

const aprovado = (p) => Boolean(p && (p.aprovado || p.passadoDireto));

// Carrega tudo que a trilha precisa em poucas consultas (sem N+1).
const carregarDados = async (usuarioId, mentoriaId) => {
  const mentoria = await Mentoria.findByPk(mentoriaId);
  if (!mentoria || mentoria.status === "removido_legado") throw erroHttp(404, "Mentoria não encontrada.");
  const [regras, metas, ciclos, progressos, abertas] = await Promise.all([
    regrasDaMentoria(mentoria),
    Meta.findAll({ where: { mentoriaId, status: { [Op.notIn]: ["removido_legado", "inativa"] } }, order: [["ordem", "ASC"], ["numero", "ASC"], ["id", "ASC"]], raw: true }),
    Ciclo.findAll({
      where: { mentoriaId, status: "ativo" },
      include: [
        { model: Disciplina, attributes: ["id", "nome", "cor", "imagemUrl"] },
        { model: Conteudo, attributes: ["id", "nome"] },
      ],
      order: [["ordem", "ASC"], ["id", "ASC"]],
    }),
    ProgressoCiclo.findAll({ where: { usuarioId, mentoriaId }, raw: true }),
    Avaliacao.findAll({ where: { usuarioId, mentoriaId, status: "aberta" }, attributes: ["id", "cicloId"], raw: true }),
  ]);
  return { mentoria, regras, metas, ciclos, progressos, abertas };
};

const limiteTentativas = (ciclo, regras, progresso) => {
  const base = ciclo.maxTentativas ?? regras.maxTentativas;
  return base > 0 ? base + (progresso?.tentativasExtras || 0) : 0;
};

export const montarTrilha = async (usuarioId, mentoriaId) => {
  const { mentoria, regras, metas, ciclos, progressos, abertas } = await carregarDados(usuarioId, mentoriaId);
  const progressoDe = new Map(progressos.map((p) => [p.cicloId, p]));
  const abertaDe = new Map(abertas.map((a) => [a.cicloId, a.id]));
  const posicaoMeta = new Map(metas.map((m, i) => [m.id, i]));
  const metaPorId = new Map(metas.map((m) => [m.id, m]));

  // Etapas por disciplina, na ordem das metas.
  const etapas = new Map(); // disciplinaId -> Map(metaId -> ciclos[])
  for (const c of ciclos) {
    if (!posicaoMeta.has(c.metaId)) continue;
    if (!etapas.has(c.disciplinaId)) etapas.set(c.disciplinaId, new Map());
    const porMeta = etapas.get(c.disciplinaId);
    if (!porMeta.has(c.metaId)) porMeta.set(c.metaId, []);
    porMeta.get(c.metaId).push(c);
  }

  const estadoCiclo = new Map(); // cicloId -> { aberto, motivo }
  for (const [, porMeta] of etapas) {
    const ordenadas = [...porMeta.entries()].sort((a, b) => posicaoMeta.get(a[0]) - posicaoMeta.get(b[0]));
    let anteriorConcluida = true;
    let motivoAnterior = null;
    for (const [metaId, lista] of ordenadas) {
      const aprovados = lista.filter((c) => aprovado(progressoDe.get(c.id))).length;
      for (const c of lista) {
        const p = progressoDe.get(c.id);
        const liberadoManual = p?.liberadoAdmin || (regras.respeitarLiberacoesLegado && p?.liberadoLegado);
        const aberto = regras.progressaoLivre || anteriorConcluida || liberadoManual || aprovado(p);
        estadoCiclo.set(c.id, { aberto, motivo: aberto ? null : motivoAnterior });
      }
      const pct = lista.length ? (aprovados / lista.length) * 100 : 100;
      const concluida = pct >= regras.percentualConclusaoMeta;
      if (!concluida && anteriorConcluida) {
        const faltam = Math.max(1, Math.ceil((regras.percentualConclusaoMeta / 100) * lista.length) - aprovados);
        const meta = metaPorId.get(metaId);
        motivoAnterior = `Aprove mais ${faltam} ${faltam === 1 ? "etapa" : "etapas"} de ${lista[0].Disciplina?.nome || "disciplina"} na ${rotuloMeta(meta)} (mínimo de ${regras.percentualConclusaoMeta}%).`;
      }
      anteriorConcluida = anteriorConcluida && concluida;
    }
  }

  const resumoCiclo = (c) => {
    const p = progressoDe.get(c.id);
    const estado = estadoCiclo.get(c.id) || { aberto: false, motivo: null };
    const limite = limiteTentativas(c, regras, p);
    let status = "bloqueado";
    if (aprovado(p)) status = "aprovado";
    else if (estado.aberto) status = p?.tentativasUsadas ? "em_andamento" : "disponivel";
    return {
      id: c.id,
      tipo: c.tipo,
      titulo: c.titulo,
      conteudo: c.Conteudo ? { id: c.Conteudo.id, nome: c.Conteudo.nome } : null,
      questoesPrevistas: c.questoesPrevistas,
      percentualMinimo: Number(c.percentualMinimo ?? regras.percentualMinimoAvaliacao),
      status,
      melhorPercentual: Number(p?.melhorPercentual || 0),
      tentativasUsadas: p?.tentativasUsadas || 0,
      tentativasRestantes: limite ? Math.max(0, limite - (p?.tentativasUsadas || 0)) : null,
      avaliacaoAbertaId: abertaDe.get(c.id) || null,
      passadoDireto: Boolean(p?.passadoDireto),
      motivoBloqueio: status === "bloqueado" ? estado.motivo || "Conclua a etapa anterior desta disciplina." : null,
    };
  };

  let totalGeral = 0;
  let aprovadosGeral = 0;
  let proximoPasso = null;
  const metasSaida = metas.map((meta) => {
    const doMeta = ciclos.filter((c) => c.metaId === meta.id);
    const porDisciplina = new Map();
    for (const c of doMeta) {
      if (!porDisciplina.has(c.disciplinaId)) porDisciplina.set(c.disciplinaId, { disciplina: c.Disciplina, ciclos: [] });
      porDisciplina.get(c.disciplinaId).ciclos.push(resumoCiclo(c));
    }
    const disciplinas = [...porDisciplina.values()].map(({ disciplina, ciclos: lista }) => ({
      id: disciplina?.id,
      nome: disciplina?.nome || "Disciplina",
      cor: disciplina?.cor || null,
      total: lista.length,
      aprovados: lista.filter((c) => c.status === "aprovado").length,
      ciclos: lista,
    }));
    const total = doMeta.length;
    const aprovadosMeta = disciplinas.reduce((s, d) => s + d.aprovados, 0);
    totalGeral += total;
    aprovadosGeral += aprovadosMeta;
    const todos = disciplinas.flatMap((d) => d.ciclos);
    if (!proximoPasso) {
      const alvo = todos.find((c) => c.status === "em_andamento") || todos.find((c) => c.status === "disponivel");
      if (alvo) proximoPasso = { metaId: meta.id, metaTitulo: rotuloMeta(meta), ciclo: alvo };
    }
    const percentual = total ? Math.round((aprovadosMeta / total) * 100) : 0;
    return {
      id: meta.id,
      numero: meta.numero,
      titulo: rotuloMeta(meta),
      descricao: meta.descricao,
      total,
      aprovados: aprovadosMeta,
      percentual,
      status: total && aprovadosMeta === total ? "concluida" : todos.every((c) => c.status === "bloqueado") ? "bloqueada" : "em_andamento",
      disciplinas,
    };
  }).filter((m) => m.total > 0);

  return {
    mentoria: { id: mentoria.id, nome: mentoria.nome, descricao: mentoria.descricao, imagemUrl: mentoria.imagemUrl, banca: mentoria.banca, cargo: mentoria.cargo },
    regras: {
      percentualMinimoAvaliacao: regras.percentualMinimoAvaliacao,
      percentualConclusaoMeta: regras.percentualConclusaoMeta,
      maxTentativas: regras.maxTentativas,
      progressaoLivre: regras.progressaoLivre,
    },
    progresso: { total: totalGeral, aprovados: aprovadosGeral, percentual: totalGeral ? Math.round((aprovadosGeral / totalGeral) * 100) : 0 },
    proximoPasso,
    metas: metasSaida,
  };
};

export const rotuloMeta = (meta) => {
  if (!meta) return "meta";
  const titulo = String(meta.titulo || "").trim();
  if (titulo) return titulo;
  return `Meta ${String(meta.numero || meta.ordem || "").padStart(2, "0")}`;
};

// Pode iniciar avaliação deste ciclo agora? Devolve { ciclo, regras } ou lança 403/409.
export const validarInicioAvaliacao = async (usuario, cicloId) => {
  const ciclo = await Ciclo.findByPk(cicloId);
  if (!ciclo || ciclo.status !== "ativo") throw erroHttp(404, "Etapa não encontrada.");
  await garantirAcesso(usuario, ciclo.mentoriaId);
  const trilha = await montarTrilha(usuario.id, ciclo.mentoriaId);
  const item = trilha.metas.flatMap((m) => m.disciplinas.flatMap((d) => d.ciclos)).find((c) => c.id === ciclo.id);
  if (!item) throw erroHttp(404, "Etapa não encontrada nesta mentoria.");
  if (item.status === "bloqueado" && !ehEquipe(usuario)) throw erroHttp(403, item.motivoBloqueio);
  if (item.tentativasRestantes === 0 && item.status !== "aprovado" && !ehEquipe(usuario)) {
    throw erroHttp(409, "Você usou todas as tentativas desta etapa. Fale com a equipe para liberar uma nova tentativa.");
  }

  const regras = await regrasDaMentoria(await Mentoria.findByPk(ciclo.mentoriaId));
  if (regras.esperaEntreTentativasHoras > 0 && item.status !== "aprovado") {
    const ultima = await Avaliacao.findOne({ where: { usuarioId: usuario.id, cicloId, status: "finalizada" }, order: [["finalizadoEm", "DESC"]] });
    const libera = ultima?.finalizadoEm ? new Date(ultima.finalizadoEm.getTime() + regras.esperaEntreTentativasHoras * 3600_000) : null;
    if (libera && libera > new Date() && !ehEquipe(usuario)) {
      throw erroHttp(409, `Nova tentativa disponível em ${libera.toLocaleString("pt-BR", { timeZone: "America/Fortaleza" })}. Aproveite para revisar o conteúdo.`);
    }
  }

  if (regras.exigirVideoaulas && !ehEquipe(usuario)) {
    const pendentes = await aulasPendentes(usuario.id, ciclo, regras.percentualVideoConcluido);
    if (pendentes.length) throw erroHttp(409, `Assista às videoaulas desta etapa antes da avaliação (faltam ${pendentes.length}).`);
  }
  return { ciclo, regras };
};

// Aulas ligadas à meta/disciplina do ciclo que o aluno ainda não concluiu.
export const aulasPendentes = async (usuarioId, ciclo, percentualMinimo) => {
  const vinculos = await RecursoVinculo.findAll({ where: { mentoriaId: ciclo.mentoriaId, metaId: ciclo.metaId, disciplinaId: ciclo.disciplinaId }, raw: true });
  if (!vinculos.length) return [];
  const aulas = await Aula.findAll({ where: { recursoId: vinculos.map((v) => v.recursoId), status: "ativo" }, raw: true });
  const progresso = await VideoProgresso.findAll({ where: { usuarioId, videoId: aulas.map((a) => a.videoId).filter(Boolean) }, raw: true });
  const feito = new Map(progresso.map((p) => [p.videoId, p]));
  return aulas.filter((a) => {
    const p = feito.get(a.videoId);
    return !(p && (p.concluida || p.percentual >= percentualMinimo));
  });
};

// Registra o resultado de uma avaliação finalizada no progresso do ciclo.
export const registrarResultado = async ({ usuarioId, ciclo, percentual, aprovadoAgora, transaction }) => {
  const [progresso] = await ProgressoCiclo.findOrCreate({
    where: { usuarioId, cicloId: ciclo.id },
    defaults: { usuarioId, cicloId: ciclo.id, mentoriaId: ciclo.mentoriaId, iniciadoEm: new Date() },
    transaction,
  });
  const jaAprovado = aprovado(progresso);
  await progresso.update(
    {
      tentativasUsadas: progresso.tentativasUsadas + 1,
      melhorPercentual: Math.max(Number(progresso.melhorPercentual), percentual),
      aprovado: progresso.aprovado || aprovadoAgora,
      concluidoEm: !jaAprovado && aprovadoAgora ? new Date() : progresso.concluidoEm,
      origem: "plataforma",
    },
    { transaction },
  );
  return { primeiraAprovacao: !jaAprovado && aprovadoAgora };
};
