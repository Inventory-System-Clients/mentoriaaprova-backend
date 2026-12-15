import { sequelize } from "../database/connection.js";
import { VisitaDia } from "../models/index.js";
import { lerGrupo } from "./configuracaoService.js";
import { resumo as resumoGamificacao, verificarConquistas, vitrine as vitrineDe, nivelDe, xpTotal } from "./gamificacaoService.js";
import { Usuario } from "../models/index.js";
import { visualAtual, guardaRoupa, validarVisual, NOME_PARTE } from "./mascote/visual.js";
import { mentoriasDoAluno } from "./alunoService.js";
import { hojeISO } from "./progressaoService.js";
import { calcularHumor } from "./mascote/humor.js";
import { primeiroNome } from "./whatsapp/mensagens.js";

const q = async (sql, replacements = {}) => (await sequelize.query(sql, { replacements }))[0];
const diaFortaleza = (d) => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Fortaleza" }).format(new Date(d));
const diasEntre = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86_400_000);
const menosDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

// Registra a visita do dia (uma linha por aluno por dia; repetidas são ignoradas).
const registrarVisita = (usuarioId, dia) => VisitaDia.bulkCreate([{ usuarioId, dia }], { ignoreDuplicates: true }).catch(() => {});

// Aparência do Aprovinho deste aluno: roupa (liberada por nível) e o que já ganhou.
export const aparencia = async (usuarioId) => {
  const [u, xp, vit] = await Promise.all([
    Usuario.findByPk(usuarioId, { attributes: ["preferencias"] }),
    xpTotal(usuarioId),
    vitrineDe(usuarioId),
  ]);
  const { nivel } = nivelDe(xp);
  return { nivel, visual: visualAtual(u?.preferencias, nivel), vitrine: vit };
};

export const guardaRoupaDoAluno = async (usuarioId) => {
  const { nivel, visual } = await aparencia(usuarioId);
  return { nivel, visual, itens: guardaRoupa(nivel), partes: NOME_PARTE };
};

export const vestir = async (usuarioId, dados) => {
  const u = await Usuario.findByPk(usuarioId, { attributes: ["id", "preferencias"] });
  const { nivel } = nivelDe(await xpTotal(usuarioId));
  const novo = validarVisual(dados, nivel);
  const atual = u.preferencias || {};
  await u.update({ preferencias: { ...atual, mascoteVisual: { ...(atual.mascoteVisual || {}), ...novo } } });
  return { visual: visualAtual(u.preferencias, nivel) };
};

export const estadoDoMascote = async (usuario) => {
  const config = await lerGrupo("gamificacao");
  const hoje = hojeISO();
  // A visita conta para a presença do mês mesmo com o mascote desligado.
  await registrarVisita(usuario.id, hoje);
  await verificarConquistas(usuario.id).catch((e) => console.error("[conquistas]", e.message));
  if (!config.mascoteAtivo) return { ativo: false };
  const [[sinais], [visitas], gam, mentorias] = await Promise.all([
    q(
      `SELECT
         GREATEST(
           (SELECT MAX(dia)::timestamp + INTERVAL '12 hours' FROM xp_eventos WHERE usuario_id = :u),
           (SELECT MAX(finalizado_em) FROM avaliacoes WHERE usuario_id = :u AND status = 'finalizada'),
           (SELECT MAX(updated_at) FROM video_progresso WHERE usuario_id = :u AND segundos_assistidos > 0)
         ) AS ultima,
         (SELECT COUNT(*) FROM video_progresso WHERE usuario_id = :u AND concluida AND updated_at >= NOW() - INTERVAL '7 days')::int AS aulas7,
         (SELECT COUNT(*) FROM avaliacoes WHERE usuario_id = :u AND status = 'finalizada' AND finalizado_em >= NOW() - INTERVAL '7 days')::int AS provas7,
         (SELECT ROUND(AVG(percentual))::int FROM avaliacoes WHERE usuario_id = :u AND status = 'finalizada' AND finalizado_em >= NOW() - INTERVAL '7 days') AS media7`,
      { u: usuario.id },
    ),
    q(`SELECT COUNT(*)::int AS n FROM visitas_dia WHERE usuario_id = :u AND dia >= :desde`, { u: usuario.id, desde: menosDias(hoje, 6) }),
    resumoGamificacao(usuario.id),
    mentoriasDoAluno(usuario.id).catch(() => []),
  ]);
  const ultimaDia = sinais.ultima ? diaFortaleza(sinais.ultima) : null;
  const s = {
    nome: primeiroNome(usuario.nome),
    diasSemEstudo: ultimaDia ? Math.max(0, diasEntre(ultimaDia, hoje)) : null,
    aulas7: sinais.aulas7,
    provas7: sinais.provas7,
    media7: sinais.media7,
    visitas7: visitas.n,
    sequencia: gam.sequencia,
    estudouHoje: gam.estudouHoje || ultimaDia === hoje,
    metaAtingida: gam.metaDiaria?.atingida,
  };
  const r = calcularHumor(s, { diasSaudade: config.mascoteDiasSaudade });
  const proxima = mentorias.find((m) => m.proximoPasso);
  const acao = proxima
    ? { rotulo: r.humor === "saudade" || r.humor === "triste" ? "Voltar a estudar" : "Próxima etapa", detalhe: proxima.proximoPasso.ciclo?.titulo || proxima.nome, link: `/aluno/mentorias/${proxima.id}?ciclo=${proxima.proximoPasso.ciclo?.id || ""}` }
    : { rotulo: "Ver aulas", detalhe: null, link: "/aluno/aulas-gravadas" };
  const visual = await aparencia(usuario.id);
  return {
    ativo: true,
    ...r,
    ...visual,
    sinais: { sequencia: s.sequencia, aulas7: s.aulas7, provas7: s.provas7, media7: s.media7, visitas7: s.visitas7, diasSemEstudo: s.diasSemEstudo, metaDiaria: gam.metaDiaria },
    acao,
    dia: hoje,
  };
};
