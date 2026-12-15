import { Op } from "sequelize";
import { sequelize } from "../../database/connection.js";
import { MensagemWhatsapp, Usuario } from "../../models/index.js";
import { lerGrupo } from "../configuracaoService.js";
import { calcularSequencia } from "../gamificacaoService.js";
import { hojeISO } from "../progressaoService.js";
import { env } from "../../config/env.js";
import { erroHttp, paginacao, respostaPaginada } from "../../utils/http.js";
import { planejarMensagem, normalizarTelefone, dentroDaJanela, textoDuvidaRespondida, primeiroNome, textoCobranca } from "./mensagens.js";
import { enviarTexto } from "./evolution.js";

// Aprovinho no WhatsApp: a cada ciclo, planeja as mensagens do dia (sem
// repetir) e envia a fila devagar, dentro do horário e dos limites.

const q = async (sql, replacements = {}) => (await sequelize.query(sql, { replacements }))[0];
const diaFortaleza = (d) => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Fortaleza" }).format(new Date(d));
const diasEntre = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86_400_000);
const linkPlataforma = () => (env.frontendUrls[0] ? `${env.frontendUrls[0].replace(/\/$/, "")}/aluno` : "");
const optou = (preferencias) => preferencias?.whatsappAprovinho !== false;

// Sinais de todos os alunos ativos com telefone, numa consulta só.
const sinaisDosAlunos = async () => {
  const linhas = await q(`
    SELECT u.id, u.nome, u.telefone, u.preferencias, u.created_at AS "criadoEm",
      GREATEST(
        (SELECT MAX(dia)::timestamp + INTERVAL '12 hours' FROM xp_eventos x WHERE x.usuario_id = u.id),
        (SELECT MAX(finalizado_em) FROM avaliacoes v WHERE v.usuario_id = u.id AND v.status = 'finalizada'),
        (SELECT MAX(updated_at) FROM video_progresso p WHERE p.usuario_id = u.id AND p.segundos_assistidos > 0)
      ) AS ultima,
      (SELECT COUNT(*) FROM avaliacoes v WHERE v.usuario_id = u.id AND v.status = 'finalizada' AND v.finalizado_em >= NOW() - INTERVAL '7 days')::int AS provas7,
      (SELECT ROUND(AVG(percentual))::int FROM avaliacoes v WHERE v.usuario_id = u.id AND v.status = 'finalizada' AND v.finalizado_em >= NOW() - INTERVAL '7 days') AS media7,
      (SELECT array_agg(DISTINCT dia::text) FROM xp_eventos x WHERE x.usuario_id = u.id AND x.dia >= CURRENT_DATE - 120) AS dias
    FROM usuarios u
    WHERE u.papel = 'ALUNO' AND u.status = 'ativo' AND u.telefone IS NOT NULL AND LENGTH(u.telefone) >= 10
      AND EXISTS (SELECT 1 FROM matriculas m WHERE m.usuario_id = u.id AND m.status = 'ativa' AND (m.data_fim IS NULL OR m.data_fim >= CURRENT_DATE))`);
  const hoje = hojeISO();
  return linhas.map((l) => {
    const ultimaDia = l.ultima ? diaFortaleza(l.ultima) : null;
    return {
      usuarioId: l.id,
      nome: primeiroNome(l.nome),
      telefone: normalizarTelefone(l.telefone),
      optou: optou(l.preferencias),
      diasSemEstudo: ultimaDia ? Math.max(0, diasEntre(ultimaDia, hoje)) : null,
      ultimaDia,
      diasDeConta: diasEntre(diaFortaleza(l.criadoEm), hoje),
      provas7: l.provas7,
      media7: l.media7,
      sequencia: calcularSequencia(l.dias || [], hoje),
    };
  });
};

// Quem receberia mensagem agora (sem gravar nada) — usado na prévia e no ciclo.
export const planejar = async () => {
  const [cfg, gam] = await Promise.all([lerGrupo("whatsapp"), lerGrupo("gamificacao")]);
  const hoje = hojeISO();
  const alunos = await sinaisDosAlunos();
  const recentes = new Map((await q(
    `SELECT usuario_id, COUNT(*)::int AS n FROM mensagens_whatsapp
      WHERE created_at >= NOW() - INTERVAL '7 days' AND status IN ('pendente','enviada','simulada') AND tipo <> 'duvida' AND tipo <> 'teste' AND tipo NOT LIKE 'cobranca%'
      GROUP BY usuario_id`,
  )).map((l) => [l.usuario_id, l.n]));
  const jaUsadas = new Set((await MensagemWhatsapp.findAll({ attributes: ["referencia"], where: { createdAt: { [Op.gte]: new Date(Date.now() - 120 * 86_400_000) }, referencia: { [Op.ne]: null } }, raw: true })).map((m) => m.referencia));
  const plano = [];
  const ignorados = { semTelefone: 0, naoQuer: 0, limiteSemana: 0 };
  for (const s of alunos) {
    const m = planejarMensagem(s, { hoje, diasSaudade: gam.mascoteDiasSaudade, enviarSaudade: cfg.enviarSaudade, enviarNotasBaixas: cfg.enviarNotasBaixas, enviarParabens: cfg.enviarParabens, link: linkPlataforma() });
    if (!m || jaUsadas.has(m.referencia)) continue;
    if (!s.telefone) { ignorados.semTelefone++; continue; }
    if (!s.optou) { ignorados.naoQuer++; continue; }
    if ((recentes.get(s.usuarioId) || 0) >= cfg.maxPorAlunoSemana) { ignorados.limiteSemana++; continue; }
    plano.push({ usuarioId: s.usuarioId, nome: s.nome, telefone: s.telefone, ...m });
  }
  return { plano, ignorados, alunosAnalisados: alunos.length };
};

let rodando = false;

// Um ciclo: planeja (se dentro do horário) e envia o que der.
export const ciclo = async ({ forcar = false } = {}) => {
  if (rodando) return { emAndamento: true };
  const cfg = await lerGrupo("whatsapp");
  // Avisos de cobrança saem mesmo com o mascote desligado.
  if (!cfg.ativo && !cfg.avisosCobranca && !forcar) return { desligado: true };
  if (!dentroDaJanela(new Date(), cfg.horaInicio, cfg.horaFim)) return { foraDoHorario: true };
  rodando = true;
  try {
    // "enviando" esquecida (servidor reiniciou no meio): pode ou não ter saído; não reenvia sozinha.
    await MensagemWhatsapp.update({ status: "erro", erro: "Interrompida durante o envio; confira antes de reenviar" }, { where: { status: "enviando", updatedAt: { [Op.lt]: new Date(Date.now() - 15 * 60_000) } } });
    // Pendentes velhas perdem o sentido ("faz 3 dias…" enviada uma semana depois).
    await MensagemWhatsapp.update({ status: "cancelada", erro: "Expirou na fila" }, { where: { status: "pendente", createdAt: { [Op.lt]: new Date(Date.now() - 36 * 3_600_000) } } });
    const { plano } = cfg.ativo || forcar ? await planejar() : { plano: [] };
    if (plano.length) {
      await MensagemWhatsapp.bulkCreate(plano.map((p) => ({ usuarioId: p.usuarioId, telefone: p.telefone, tipo: p.tipo, texto: p.texto, referencia: p.referencia })), { ignoreDuplicates: true });
    }
    const enviadasHoje = await MensagemWhatsapp.count({ where: { status: ["enviada", "simulada"], enviadaEm: { [Op.gte]: new Date(`${hojeISO()}T00:00:00-03:00`) } } });
    const vagas = Math.max(0, cfg.maxPorDia - enviadasHoje);
    // O ciclo roda a cada 10 min; envia o que cabe nesse intervalo.
    const porCiclo = Math.min(vagas, Math.max(1, Math.floor(540 / cfg.segundosEntreEnvios)));
    // Cobrança primeiro; do mascote só se ele estiver ligado.
    const tipos = cfg.ativo || forcar ? {} : { tipo: { [Op.like]: "cobranca%" } };
    const fila = await MensagemWhatsapp.findAll({ where: { status: "pendente", ...tipos }, order: [[sequelize.literal("CASE WHEN tipo LIKE 'cobranca%' THEN 0 ELSE 1 END"), "ASC"], ["createdAt", "ASC"]], limit: porCiclo });
    let enviadas = 0;
    let erros = 0;
    for (const [i, m] of fila.entries()) {
      if (i > 0 && !cfg.modoSimulacao) await new Promise((ok) => setTimeout(ok, cfg.segundosEntreEnvios * 1000));
      const ok = await enviarUma(m, cfg.modoSimulacao);
      ok ? enviadas++ : erros++;
    }
    return { planejadas: plano.length, enviadas, erros, simulacao: cfg.modoSimulacao };
  } finally {
    rodando = false;
  }
};

const enviarUma = async (m, simulacao) => {
  // Reserva a mensagem: se outra instância (ou outro ciclo) já pegou, pula.
  const [reservadas] = await MensagemWhatsapp.update({ status: "enviando" }, { where: { id: m.id, status: "pendente" } });
  if (!reservadas) return false;
  await m.reload();
  // O aluno pode ter desligado depois de a mensagem entrar na fila.
  if (m.usuarioId && m.tipo !== "teste" && !m.tipo.startsWith("cobranca")) {
    const u = await Usuario.findByPk(m.usuarioId, { attributes: ["preferencias", "status"] });
    if (!u || u.status !== "ativo" || !optou(u.preferencias)) {
      await m.update({ status: "cancelada", erro: "Aluno desativou as mensagens" });
      return false;
    }
  }
  if (simulacao) {
    await m.update({ status: "simulada", enviadaEm: new Date(), tentativas: m.tentativas + 1 });
    return true;
  }
  try {
    await enviarTexto(m.telefone, m.texto);
    await m.update({ status: "enviada", enviadaEm: new Date(), tentativas: m.tentativas + 1, erro: null });
    return true;
  } catch (e) {
    const tentativas = m.tentativas + 1;
    await m.update({ status: tentativas >= 3 ? "erro" : "pendente", tentativas, erro: String(e.message).slice(0, 500) });
    return false;
  }
};

// Agendamento: a cada 10 minutos.
export const iniciarAgendamento = () => {
  const rodar = () => ciclo().catch((e) => console.error("[whatsapp]", e.message));
  setTimeout(rodar, 90_000).unref();
  setInterval(rodar, 10 * 60_000).unref();
};

// ------------------------------------------------------------- painel
export const testar = async ({ telefone, texto }, autorId) => {
  const numero = normalizarTelefone(telefone);
  if (!numero) throw erroHttp(422, "Telefone inválido. Use DDD + número.");
  const corpo = String(texto || "").trim() || "Oi! Aqui é o Aprovinho, da Mentoria Aprova. Esta é uma mensagem de teste.";
  const m = await MensagemWhatsapp.create({ telefone: numero, tipo: "teste", texto: corpo.slice(0, 2000), criadaPor: autorId });
  try {
    await enviarTexto(numero, m.texto);
    await m.update({ status: "enviada", enviadaEm: new Date(), tentativas: 1 });
  } catch (e) {
    await m.update({ status: "erro", tentativas: 1, erro: String(e.message).slice(0, 500) });
    throw e;
  }
  return m;
};

export const avisarDuvidaRespondida = async (duvida, aulaTitulo) => {
  const cfg = await lerGrupo("whatsapp");
  if (!cfg.ativo || !cfg.avisarDuvidaRespondida) return;
  const u = await Usuario.findByPk(duvida.usuarioId, { attributes: ["id", "nome", "telefone", "preferencias"] });
  const numero = normalizarTelefone(u?.telefone);
  if (!numero || !optou(u.preferencias)) return;
  await MensagemWhatsapp.bulkCreate([{
    usuarioId: u.id, telefone: numero, tipo: "duvida", referencia: `duvida:${duvida.id}`,
    texto: textoDuvidaRespondida({ nome: primeiroNome(u.nome), aula: aulaTitulo, link: linkPlataforma() }),
  }], { ignoreDuplicates: true });
};

export const listar = async (query) => {
  const pg = paginacao(query, { padrao: 30 });
  const where = {};
  if (query.status) where.status = query.status;
  if (query.tipo) where.tipo = query.tipo;
  if (query.usuarioId) where.usuarioId = Number(query.usuarioId) || 0;
  return respostaPaginada(await MensagemWhatsapp.findAndCountAll({
    where, include: [{ model: Usuario, attributes: ["id", "nome"] }], order: [["createdAt", "DESC"]], limit: pg.limit, offset: pg.offset,
  }), pg);
};

export const resumo = async () => {
  const [[c]] = await Promise.all([q(`
    SELECT COUNT(*) FILTER (WHERE status = 'pendente')::int AS pendentes,
           COUNT(*) FILTER (WHERE status IN ('enviada','simulada') AND enviada_em >= NOW() - INTERVAL '24 hours')::int AS "ultimas24h",
           COUNT(*) FILTER (WHERE status IN ('enviada','simulada') AND enviada_em >= NOW() - INTERVAL '7 days')::int AS "ultimos7d",
           COUNT(*) FILTER (WHERE status = 'erro' AND updated_at >= NOW() - INTERVAL '7 days')::int AS erros
      FROM mensagens_whatsapp`)]);
  return c;
};

export const acaoMensagem = async (id, acao) => {
  const m = await MensagemWhatsapp.findByPk(id);
  if (!m) throw erroHttp(404, "Mensagem não encontrada.");
  if (acao === "cancelar") {
    if (m.status !== "pendente") throw erroHttp(409, "Só mensagens na fila podem ser canceladas.");
    await m.update({ status: "cancelada", erro: "Cancelada pela equipe" });
  } else if (acao === "reenviar") {
    if (m.status !== "erro") throw erroHttp(409, "Só mensagens com erro podem ser reenviadas.");
    await m.update({ status: "pendente", tentativas: 0, erro: null });
  } else throw erroHttp(422, "Ação inválida.");
  return m;
};

// Aviso de cobrança para a fila (uma vez por referência). Respeita só o
// liga/desliga "avisosCobranca"; o aluno não desliga avisos do próprio pagamento.
export const avisarCobranca = async (usuarioId, tipo, dados = {}) => {
  const cfg = await lerGrupo("whatsapp");
  if (!cfg.avisosCobranca) return;
  const u = await Usuario.findByPk(usuarioId, { attributes: ["id", "nome", "telefone"] });
  const numero = normalizarTelefone(u?.telefone);
  if (!numero) return;
  const texto = textoCobranca(tipo, { ...dados, nome: primeiroNome(u.nome), linkSite: env.frontendUrls[0] ? `${env.frontendUrls[0].replace(/\/$/, "")}/aluno/assinatura` : "" });
  if (!texto) return;
  await MensagemWhatsapp.bulkCreate([{ usuarioId: u.id, telefone: numero, tipo, texto, referencia: `cobranca:${dados.referencia || `${tipo}:${Date.now()}`}` }], { ignoreDuplicates: true });
};
