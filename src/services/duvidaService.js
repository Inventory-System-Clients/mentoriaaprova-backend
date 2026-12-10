import { Op } from "sequelize";
import { Duvida, Aula, RecursoVinculo, Matricula, Usuario, Mentoria, Notificacao } from "../models/index.js";
import { erroHttp, paginacao, respostaPaginada } from "../utils/http.js";
import { obterAula } from "./alunoService.js";
import { avisarDuvidaRespondida } from "./whatsapp/fila.js";

// Dúvidas dos alunos sobre as aulas, respondidas pela equipe no painel.

// Mentoria da dúvida: a da aula em que o aluno está matriculado.
const mentoriaDaAula = async (usuarioId, aulaId) => {
  const aula = await Aula.findByPk(aulaId, { attributes: ["recursoId"] });
  if (!aula) return null;
  const vinculos = await RecursoVinculo.findAll({ where: { recursoId: aula.recursoId, mentoriaId: { [Op.ne]: null } }, attributes: ["mentoriaId"], raw: true });
  if (!vinculos.length) return null;
  const mat = await Matricula.findOne({ where: { usuarioId, mentoriaId: vinculos.map((v) => v.mentoriaId), status: "ativa" }, attributes: ["mentoriaId"] });
  return mat?.mentoriaId ?? vinculos[0].mentoriaId;
};

export const doAluno = {
  listar: (usuarioId, aulaId) => Duvida.findAll({
    where: { usuarioId, ...(aulaId ? { aulaId } : {}), status: { [Op.ne]: "arquivada" } },
    include: [{ model: Usuario, as: "respondente", attributes: ["id", "nome"] }],
    order: [["createdAt", "DESC"]],
    limit: 50,
  }),
  criar: async (usuario, { aulaId, texto }) => {
    const t = String(texto || "").trim();
    if (t.length < 10) throw erroHttp(422, "Escreva a sua dúvida com um pouco mais de detalhe.");
    const idAula = Number(aulaId) || null;
    if (idAula) await obterAula(usuario, idAula); // garante acesso à aula
    const abertas = await Duvida.count({ where: { usuarioId: usuario.id, status: "aberta", createdAt: { [Op.gte]: new Date(Date.now() - 86_400_000) } } });
    if (abertas >= 10) throw erroHttp(429, "Você já enviou 10 dúvidas hoje. Aguarde as respostas da equipe.");
    return Duvida.create({ usuarioId: usuario.id, aulaId: idAula, mentoriaId: idAula ? await mentoriaDaAula(usuario.id, idAula) : null, texto: t.slice(0, 3000) });
  },
};

export const daEquipe = {
  listar: async (query) => {
    const pg = paginacao(query, { padrao: 30 });
    const where = { status: query.status || "aberta" };
    if (query.mentoriaId) where.mentoriaId = Number(query.mentoriaId) || 0;
    return respostaPaginada(await Duvida.findAndCountAll({
      where,
      include: [
        { model: Usuario, attributes: ["id", "nome"] },
        { model: Usuario, as: "respondente", attributes: ["id", "nome"] },
        { model: Aula, attributes: ["id", "titulo"] },
        { model: Mentoria, attributes: ["id", "nome"] },
      ],
      order: [["createdAt", where.status === "aberta" ? "ASC" : "DESC"]],
      limit: pg.limit,
      offset: pg.offset,
    }), pg);
  },
  contagem: () => Duvida.count({ where: { status: "aberta" } }),
  responder: async (id, autor, resposta) => {
    const d = await Duvida.findByPk(id, { include: [{ model: Aula, attributes: ["id", "titulo"] }] });
    if (!d) throw erroHttp(404, "Dúvida não encontrada.");
    const r = String(resposta || "").trim();
    if (!r) throw erroHttp(422, "Escreva a resposta.");
    const primeira = !d.resposta;
    await d.update({ resposta: r.slice(0, 5000), respondidaPor: autor.id, respondidaEm: new Date(), status: "respondida" });
    if (primeira) {
      await Notificacao.create({
        usuarioId: d.usuarioId, tipo: "duvida", titulo: "Sua dúvida foi respondida",
        mensagem: d.Aula ? `Aula: ${d.Aula.titulo}` : r.slice(0, 200), link: d.aulaId ? `/aluno/aulas/${d.aulaId}` : null,
      });
      avisarDuvidaRespondida(d, d.Aula?.titulo).catch((e) => console.error("[whatsapp] dúvida:", e.message));
    }
    return d;
  },
  arquivar: async (id) => {
    const d = await Duvida.findByPk(id);
    if (!d) throw erroHttp(404, "Dúvida não encontrada.");
    await d.update({ status: "arquivada" });
    return d;
  },
};
