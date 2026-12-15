import { Op } from "sequelize";
import { sequelize } from "../database/connection.js";
import { Avaliacao, AvaliacaoQuestao, Questao, Ciclo, CicloConteudo, Mentoria, Conteudo, Disciplina, Meta } from "../models/index.js";
import { validarInicioAvaliacao, registrarResultado, garantirAcesso, rotuloMeta } from "./progressaoService.js";
import { regrasDaMentoria, lerGrupo } from "./configuracaoService.js";
import { darXp, verificarConquistas } from "./gamificacaoService.js";
import { erroHttp } from "../utils/http.js";

// Avaliações de ciclo. Correções em relação ao sistema antigo:
// - a nota é calculada aqui, comparando com o gabarito do banco (antes o
//   navegador mandava "acertou" e o servidor só somava);
// - o gabarito não sai do servidor antes de finalizar (antes ia no HTML);
// - só o dono abre/responde a própria avaliação e só com matrícula ativa;
// - avaliação finalizada não pode ser refinalizada.

const QUESTOES_PADRAO = 20;
const ehEquipe = (u) => u.papel !== "ALUNO";

const conteudosDoCiclo = async (ciclo) => {
  const lista = await CicloConteudo.findAll({ where: { cicloId: ciclo.id }, order: [["ordem", "ASC"]], raw: true });
  if (lista.length) return lista;
  return ciclo.conteudoId ? [{ conteudoId: ciclo.conteudoId, quantidadeQuestoes: 0 }] : [];
};

// Sorteio: prioriza a banca da mentoria e questões que o aluno ainda não viu.
const sortearQuestoes = async ({ usuarioId, ciclo, banca, transaction }) => {
  const total = ciclo.questoesPrevistas || QUESTOES_PADRAO;
  const conteudos = await conteudosDoCiclo(ciclo);
  const escolhidas = [];

  const sortear = async (filtro, quantidade) => {
    if (quantidade <= 0) return;
    const [linhas] = await sequelize.query(
      `SELECT q.id, q.conteudo_id
         FROM questoes q
         LEFT JOIN (SELECT DISTINCT questao_id FROM avaliacao_questoes WHERE usuario_id = :usuarioId) vistas ON vistas.questao_id = q.id
        WHERE q.status = 'ativa' AND q.resposta_correta IS NOT NULL AND ${filtro}
          AND q.id NOT IN (:ja)
        ORDER BY (vistas.questao_id IS NULL) DESC,
                 ${banca ? "(q.banca ILIKE :banca) DESC," : ""}
                 random()
        LIMIT :quantidade`,
      { replacements: { usuarioId, quantidade, banca: banca ? `%${banca.replace(/[%_]/g, "")}%` : null, ja: escolhidas.map((e) => e.id).concat(0) }, transaction },
    );
    escolhidas.push(...linhas);
  };

  const comQuantidade = conteudos.filter((c) => c.quantidadeQuestoes > 0);
  if (comQuantidade.length) {
    for (const c of comQuantidade) await sortear(`q.conteudo_id = ${Number(c.conteudoId)}`, c.quantidadeQuestoes);
  }
  const ids = conteudos.map((c) => Number(c.conteudoId)).filter(Boolean);
  if (ids.length) await sortear(`q.conteudo_id IN (${ids.join(",")})`, total - escolhidas.length);
  // Banco sem questões suficientes no conteúdo: completa com a disciplina.
  if (escolhidas.length < total && ciclo.disciplinaId) await sortear(`q.disciplina_id = ${Number(ciclo.disciplinaId)}`, total - escolhidas.length);
  return escolhidas.slice(0, total);
};

export const iniciar = async (usuario, cicloId) => {
  const aberta = await Avaliacao.findOne({ where: { usuarioId: usuario.id, cicloId, status: "aberta" } });
  if (aberta) return { avaliacaoId: aberta.id, retomada: true };

  const { ciclo, regras } = await validarInicioAvaliacao(usuario, cicloId);
  const mentoria = await Mentoria.findByPk(ciclo.mentoriaId);
  const minimo = Number(ciclo.percentualMinimo ?? regras.percentualMinimoAvaliacao);

  return sequelize.transaction(async (transaction) => {
    // Dois cliques ao mesmo tempo não abrem duas provas: trava por aluno×etapa
    // e confere de novo dentro da transação.
    await sequelize.query("SELECT pg_advisory_xact_lock(:a, :b)", { replacements: { a: usuario.id, b: ciclo.id }, transaction });
    const jaAberta = await Avaliacao.findOne({ where: { usuarioId: usuario.id, cicloId, status: "aberta" }, transaction });
    if (jaAberta) return { avaliacaoId: jaAberta.id, retomada: true };
    const questoes = await sortearQuestoes({ usuarioId: usuario.id, ciclo, banca: mentoria?.banca, transaction });
    if (!questoes.length) throw erroHttp(409, "Ainda não há questões cadastradas para esta etapa. A equipe já foi avisada.");
    const anteriores = await Avaliacao.count({ where: { usuarioId: usuario.id, cicloId }, transaction });
    const avaliacao = await Avaliacao.create(
      {
        usuarioId: usuario.id,
        mentoriaId: ciclo.mentoriaId,
        cicloId: ciclo.id,
        tentativaNumero: anteriores + 1,
        totalQuestoes: questoes.length,
        percentualMinimo: minimo,
        tempoLimiteSegundos: regras.segundosPorQuestao ? regras.segundosPorQuestao * questoes.length : null,
        iniciadoEm: new Date(),
      },
      { transaction },
    );
    await AvaliacaoQuestao.bulkCreate(
      questoes.map((q, i) => ({ avaliacaoId: avaliacao.id, questaoId: q.id, usuarioId: usuario.id, conteudoId: q.conteudo_id, ordem: i + 1 })),
      { transaction },
    );
    return { avaliacaoId: avaliacao.id, retomada: false };
  });
};

const carregarDoDono = async (usuario, avaliacaoId) => {
  const avaliacao = await Avaliacao.findByPk(avaliacaoId);
  if (!avaliacao) throw erroHttp(404, "Avaliação não encontrada.");
  if (avaliacao.usuarioId !== usuario.id && !ehEquipe(usuario)) throw erroHttp(404, "Avaliação não encontrada.");
  return avaliacao;
};

const expirou = (a) => a.tempoLimiteSegundos && a.iniciadoEm && Date.now() > a.iniciadoEm.getTime() + (a.tempoLimiteSegundos + 15) * 1000;

export const obter = async (usuario, avaliacaoId) => {
  let avaliacao = await carregarDoDono(usuario, avaliacaoId);
  if (avaliacao.status === "aberta" && expirou(avaliacao)) {
    await finalizar(usuario, avaliacao.id, { automatica: true });
    avaliacao = await Avaliacao.findByPk(avaliacao.id);
  }
  const finalizada = avaliacao.status === "finalizada";
  const progressao = await lerGrupo("progressao");
  const comGabarito = finalizada && (progressao.mostrarGabaritoAoFinalizar || ehEquipe(usuario));

  const itens = await AvaliacaoQuestao.findAll({
    where: { avaliacaoId: avaliacao.id },
    order: [["ordem", "ASC"], ["id", "ASC"]],
    include: [{ model: comGabarito ? Questao.scope("comGabarito") : Questao, include: [{ model: Conteudo, attributes: ["id", "nome"] }] }],
  });
  const ciclo = avaliacao.cicloId ? await Ciclo.findByPk(avaliacao.cicloId, { include: [{ model: Disciplina, attributes: ["id", "nome"] }, { model: Meta, attributes: ["id", "numero", "titulo", "ordem"] }] }) : null;

  return {
    id: avaliacao.id,
    status: avaliacao.status,
    tentativaNumero: avaliacao.tentativaNumero,
    origem: avaliacao.origem,
    ciclo: ciclo ? { id: ciclo.id, titulo: ciclo.titulo, tipo: ciclo.tipo, disciplina: ciclo.Disciplina?.nome, meta: rotuloMeta(ciclo.Meta), mentoriaId: ciclo.mentoriaId } : null,
    percentualMinimo: Number(avaliacao.percentualMinimo ?? progressao.percentualMinimoAvaliacao),
    iniciadoEm: avaliacao.iniciadoEm,
    tempoLimiteSegundos: avaliacao.tempoLimiteSegundos,
    resultado: finalizada
      ? { percentual: Number(avaliacao.percentual), acertos: avaliacao.acertos, erros: avaliacao.erros, total: avaliacao.totalQuestoes, aprovado: avaliacao.aprovado, finalizadoEm: avaliacao.finalizadoEm }
      : null,
    questoes: itens.map((it) => ({
      id: it.questaoId,
      ordem: it.ordem,
      tipo: it.Questao?.tipo,
      enunciado: it.Questao?.enunciado,
      textoRelacionado: it.Questao?.textoRelacionado,
      alternativas: it.Questao?.alternativas || {},
      imagens: it.Questao?.imagens || [],
      banca: it.Questao?.banca,
      orgao: it.Questao?.orgao,
      ano: it.Questao?.ano,
      conteudo: it.Questao?.Conteudo?.nome || null,
      resposta: it.respostaAluno,
      ...(comGabarito ? { acertou: it.acertou, respostaCorreta: it.Questao?.respostaCorreta, comentario: it.Questao?.comentario } : {}),
    })),
  };
};

export const responder = async (usuario, avaliacaoId, questaoId, resposta) => {
  const avaliacao = await carregarDoDono(usuario, avaliacaoId);
  if (avaliacao.usuarioId !== usuario.id) throw erroHttp(403, "Só o próprio aluno responde a avaliação.");
  if (avaliacao.status !== "aberta") throw erroHttp(409, "Esta avaliação já foi finalizada.");
  if (expirou(avaliacao)) throw erroHttp(409, "O tempo desta avaliação acabou.");
  const item = await AvaliacaoQuestao.findOne({ where: { avaliacaoId: avaliacao.id, questaoId }, include: [{ model: Questao, attributes: ["id", "alternativas"] }] });
  if (!item) throw erroHttp(404, "Questão não pertence a esta avaliação.");
  const valor = resposta === null || resposta === "" ? null : String(resposta);
  if (valor !== null && !Object.prototype.hasOwnProperty.call(item.Questao?.alternativas || {}, valor)) throw erroHttp(422, "Alternativa inválida.");
  await item.update({ respostaAluno: valor, respondidaEm: valor ? new Date() : null });
  const respondidas = await AvaliacaoQuestao.count({ where: { avaliacaoId: avaliacao.id, respostaAluno: { [Op.ne]: null } } });
  await avaliacao.update({ respondidas });
  return { respondidas, total: avaliacao.totalQuestoes };
};

export const finalizar = async (usuario, avaliacaoId, { automatica = false } = {}) => {
  const resultado = await sequelize.transaction(async (transaction) => {
    // Trava a linha: dois cliques em "Finalizar" não contam duas tentativas.
    const avaliacao = await Avaliacao.findByPk(avaliacaoId, { transaction, lock: transaction.LOCK.UPDATE });
    // Só o dono finaliza; a finalização automática (tempo esgotado) vale para quem abrir a avaliação.
    if (!avaliacao || (avaliacao.usuarioId !== usuario.id && !automatica)) throw erroHttp(404, "Avaliação não encontrada.");
    if (avaliacao.status !== "aberta") throw erroHttp(409, "Esta avaliação já foi finalizada.");

    const itens = await AvaliacaoQuestao.findAll({ where: { avaliacaoId }, include: [{ model: Questao.scope("comGabarito"), attributes: ["id", "respostaCorreta"] }], transaction });
    let acertos = 0;
    let respondidas = 0;
    for (const it of itens) {
      const certa = it.Questao?.respostaCorreta;
      const acertou = it.respostaAluno != null && certa != null && it.respostaAluno.toLowerCase() === certa.toLowerCase();
      if (it.respostaAluno != null) respondidas++;
      if (acertou) acertos++;
      await it.update({ acertou: it.respostaAluno == null ? false : acertou }, { transaction });
    }
    const total = avaliacao.totalQuestoes || itens.length;
    const percentual = total ? Math.round((acertos / total) * 10000) / 100 : 0;
    const ciclo = await Ciclo.findByPk(avaliacao.cicloId, { transaction });
    const minimo = Number(avaliacao.percentualMinimo ?? (await regrasDaMentoria(await Mentoria.findByPk(ciclo.mentoriaId))).percentualMinimoAvaliacao);
    const aprovado = percentual >= minimo;
    await avaliacao.update({ status: "finalizada", acertos, erros: total - acertos, respondidas, percentual, aprovado, finalizadoEm: new Date() }, { transaction });

    const { primeiraAprovacao } = await registrarResultado({ usuarioId: avaliacao.usuarioId, ciclo, percentual, aprovadoAgora: aprovado, transaction });

    const gam = await lerGrupo("gamificacao");
    let xp = 0;
    const somar = async (tipo, pontos, referencia) => {
      if (await darXp({ usuarioId: avaliacao.usuarioId, tipo, pontos, referencia, transaction })) xp += pontos;
    };
    await somar("questoes", respondidas * gam.xpPorQuestaoRespondida + acertos * gam.xpPorAcerto, `avaliacao:${avaliacao.id}`);
    if (primeiraAprovacao) await somar("aprovacao_ciclo", gam.xpAprovacaoCiclo, `aprovacao_ciclo:${ciclo.id}`);
    return { avaliacao, percentual, aprovado, acertos, total, minimo, primeiraAprovacao, xp, usuarioId: avaliacao.usuarioId };
  });

  const conquistas = await verificarConquistas(resultado.usuarioId, { notaMaxima: resultado.percentual === 100 && resultado.total >= 10, forcar: true });
  return {
    avaliacaoId: resultado.avaliacao.id,
    percentual: resultado.percentual,
    aprovado: resultado.aprovado,
    acertos: resultado.acertos,
    total: resultado.total,
    percentualMinimo: resultado.minimo,
    primeiraAprovacao: resultado.primeiraAprovacao,
    xpGanho: resultado.xp,
    conquistas,
  };
};

export const historicoDoCiclo = async (usuario, cicloId) => {
  const ciclo = await Ciclo.findByPk(cicloId);
  if (!ciclo) throw erroHttp(404, "Etapa não encontrada.");
  await garantirAcesso(usuario, ciclo.mentoriaId);
  return Avaliacao.findAll({
    where: { usuarioId: usuario.id, cicloId },
    attributes: ["id", "tentativaNumero", "status", "percentual", "acertos", "totalQuestoes", "aprovado", "iniciadoEm", "finalizadoEm", "origem"],
    order: [["tentativaNumero", "DESC"]],
  });
};
