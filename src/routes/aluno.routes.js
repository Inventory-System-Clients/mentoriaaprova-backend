import { Router } from "express";
import { rota, erroHttp } from "../utils/http.js";
import { autenticar } from "../middlewares/auth.js";
import { limitar } from "../middlewares/limite.js";
import * as aluno from "../services/alunoService.js";
import * as avaliacoes from "../services/avaliacaoService.js";
import * as gamificacao from "../services/gamificacaoService.js";
import * as financeiro from "../services/financeiroService.js";
import { montarTrilha, garantirAcesso } from "../services/progressaoService.js";
import { extrasParaAluno } from "../services/mentoriaAdminService.js";
import { estadoDoMascote, guardaRoupaDoAluno, vestir } from "../services/mascoteService.js";
import { doAluno as duvidas } from "../services/duvidaService.js";
import { rankingParaAluno } from "../services/rankingMentoriaService.js";
import { Usuario, Notificacao, QuestaoReporte, AvaliacaoQuestao } from "../models/index.js";
import { somenteDigitos } from "../utils/http.js";

// Área do aluno. A equipe também pode usar (para ver como o aluno vê).
const router = Router();
router.use(autenticar);

const id = (v) => {
  const n = Number.parseInt(v, 10);
  if (!Number.isInteger(n) || n <= 0) throw erroHttp(400, "Identificador inválido.");
  return n;
};

router.get("/mascote", rota(async (req, res) => res.json(await estadoDoMascote(req.usuario))));
router.get("/mascote/guarda-roupa", rota(async (req, res) => res.json(await guardaRoupaDoAluno(req.usuario.id))));
router.put("/mascote/visual", rota(async (req, res) => res.json(await vestir(req.usuario.id, req.body))));
router.post("/conquistas/vistas", rota(async (req, res) => res.json({ marcadas: await gamificacao.marcarVistas(req.usuario.id) })));
router.get("/inicio", rota(async (req, res) => res.json(await aluno.painelInicial(req.usuario))));
router.get("/mentorias", rota(async (req, res) => res.json(await aluno.mentoriasDoAluno(req.usuario.id))));
router.get("/mentorias/:id", rota(async (req, res) => {
  await garantirAcesso(req.usuario, id(req.params.id));
  res.json(await montarTrilha(req.usuario.id, id(req.params.id)));
}));
router.get("/mentorias/:id/extras", rota(async (req, res) => {
  await garantirAcesso(req.usuario, id(req.params.id));
  res.json(await extrasParaAluno(id(req.params.id)));
}));
router.get("/mentorias/:id/ranking", rota(async (req, res) => {
  await garantirAcesso(req.usuario, id(req.params.id));
  res.json(await rankingParaAluno(id(req.params.id), req.usuario.id));
}));
router.get("/duvidas", rota(async (req, res) => res.json(await duvidas.listar(req.usuario.id, req.query.aulaId ? id(req.query.aulaId) : null))));
router.post("/duvidas", limitar({ chave: "duvida", janelaMs: 60 * 60_000, maximo: 15 }), rota(async (req, res) => res.status(201).json(await duvidas.criar(req.usuario, req.body || {}))));
router.get("/mentorias/:id/aulas", rota(async (req, res) => res.json(await aluno.aulasDaEtapa(req.usuario, { mentoriaId: id(req.params.id), metaId: req.query.metaId ? id(req.query.metaId) : null, disciplinaId: req.query.disciplinaId ? id(req.query.disciplinaId) : null }))));
router.get("/aulas-gravadas", rota(async (req, res) => res.json(await aluno.aulasGravadas(req.usuario))));

router.get("/aulas/:id", rota(async (req, res) => res.json(await aluno.obterAula(req.usuario, id(req.params.id)))));
router.post("/aulas/:id/progresso", limitar({ chave: "video", janelaMs: 60_000, maximo: 30 }), rota(async (req, res) => res.json(await aluno.registrarProgressoVideo(req.usuario, id(req.params.id), req.body || {}))));
router.post("/aulas/:id/concluir", rota(async (req, res) => res.json(await aluno.marcarAulaConcluida(req.usuario, id(req.params.id)))));
router.get("/aulas/:id/anotacoes", rota(async (req, res) => res.json(await aluno.anotacoes.listar(req.usuario.id, id(req.params.id)))));
router.post("/aulas/:id/anotacoes", rota(async (req, res) => res.status(201).json(await aluno.anotacoes.criar(req.usuario, id(req.params.id), req.body || {}))));
router.delete("/anotacoes/:id", rota(async (req, res) => {
  await aluno.anotacoes.excluir(req.usuario.id, id(req.params.id));
  res.status(204).end();
}));

router.post("/ciclos/:id/avaliacoes", rota(async (req, res) => res.status(201).json(await avaliacoes.iniciar(req.usuario, id(req.params.id)))));
router.get("/ciclos/:id/historico", rota(async (req, res) => res.json(await avaliacoes.historicoDoCiclo(req.usuario, id(req.params.id)))));
router.get("/avaliacoes/:id", rota(async (req, res) => res.json(await avaliacoes.obter(req.usuario, id(req.params.id)))));
router.put("/avaliacoes/:id/respostas", limitar({ chave: "resposta", janelaMs: 60_000, maximo: 120 }), rota(async (req, res) => res.json(await avaliacoes.responder(req.usuario, id(req.params.id), id(req.body?.questaoId), req.body?.resposta ?? null))));
router.post("/avaliacoes/:id/finalizar", rota(async (req, res) => res.json(await avaliacoes.finalizar(req.usuario, id(req.params.id)))));

router.post("/questoes/:id/reportar", limitar({ chave: "reporte", janelaMs: 60 * 60_000, maximo: 20 }), rota(async (req, res) => {
  const questaoId = id(req.params.id);
  // Só reporta questão que já apareceu para o aluno.
  if (!(await AvaliacaoQuestao.findOne({ where: { usuarioId: req.usuario.id, questaoId } }))) throw erroHttp(404, "Questão não encontrada.");
  const texto = String(req.body?.texto || "").trim();
  if (texto.length < 5) throw erroHttp(422, "Descreva o problema da questão.");
  await QuestaoReporte.create({ questaoId, usuarioId: req.usuario.id, motivo: String(req.body?.motivo || "outro").slice(0, 80), texto: texto.slice(0, 3000) });
  res.status(201).json({ ok: true });
}));

router.get("/desempenho", rota(async (req, res) => res.json(await aluno.desempenho(req.usuario.id))));
router.get("/gamificacao", rota(async (req, res) => {
  await gamificacao.verificarConquistas(req.usuario.id);
  res.json(await gamificacao.resumo(req.usuario.id));
}));
router.get("/ranking", rota(async (req, res) => {
  const mentoriaId = req.query.mentoriaId ? id(req.query.mentoriaId) : null;
  if (mentoriaId) await garantirAcesso(req.usuario, mentoriaId);
  res.json(await gamificacao.ranking({ mentoriaId, usuarioId: req.usuario.id }));
}));

router.get("/notificacoes", rota(async (req, res) => res.json(await Notificacao.findAll({ where: { usuarioId: req.usuario.id }, order: [["createdAt", "DESC"]], limit: 50 }))));
router.post("/notificacoes/lidas", rota(async (req, res) => {
  await Notificacao.update({ lidaEm: new Date() }, { where: { usuarioId: req.usuario.id, lidaEm: null } });
  res.json({ ok: true });
}));

router.get("/perfil", rota(async (req, res) => {
  const u = await Usuario.findByPk(req.usuario.id, { attributes: ["id", "nome", "email", "telefone", "cpf", "endereco", "avatarUrl", "preferencias", "consentimentoLgpdEm", "createdAt"] });
  res.json({ ...u.get({ plain: true }), cpf: u.cpf ? `***.***.${u.cpf.slice(6, 9)}-**` : null });
}));
// O aluno não troca o próprio e-mail sozinho (no antigo, trocava sem pedir senha).
router.put("/perfil", rota(async (req, res) => {
  const dados = req.body || {};
  const campos = {};
  if (dados.nome !== undefined) campos.nome = String(dados.nome).trim().slice(0, 255) || undefined;
  if (dados.telefone !== undefined) campos.telefone = somenteDigitos(dados.telefone).slice(0, 20) || null;
  // Preferências: só chaves conhecidas, mescladas com as atuais (não apaga o resto).
  if (dados.preferencias && typeof dados.preferencias === "object") {
    const atual = (await Usuario.findByPk(req.usuario.id, { attributes: ["preferencias"] }))?.preferencias || {};
    const permitidas = ["whatsappAprovinho", "tema", "somAtivo"];
    const novas = Object.fromEntries(Object.entries(dados.preferencias).filter(([k, v]) => permitidas.includes(k) && ["boolean", "string"].includes(typeof v)).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 40) : v]));
    campos.preferencias = { ...atual, ...novas };
  }
  if (dados.aceitarLgpd) campos.consentimentoLgpdEm = new Date();
  await Usuario.update(campos, { where: { id: req.usuario.id } });
  res.json({ ok: true });
}));

router.get("/assinatura", rota(async (req, res) => res.json(await financeiro.minhaAssinatura(req.usuario.id))));
router.get("/planos", rota(async (req, res) => res.json(await financeiro.planosParaAluno(req.usuario.id))));
router.get("/mentorias-disponiveis", rota(async (req, res) => res.json(await financeiro.mentoriasDisponiveis(req.usuario.id))));
router.post("/planos/simular", rota(async (req, res) => {
  const r = await financeiro.simular(id(req.body?.planoId), req.body?.cupom, req.body?.forma);
  res.json({ valorCentavos: r.valorCentavos, valorOriginalCentavos: r.valorOriginalCentavos, cupom: r.cupom, opcao: r.opcao });
}));
router.post("/assinaturas", limitar({ chave: "assinar", janelaMs: 10 * 60_000, maximo: 10 }), rota(async (req, res) => res.status(201).json(await financeiro.assinar(req.usuario, { planoId: id(req.body?.planoId), forma: req.body?.forma, cupom: req.body?.cupom }))));
router.post("/assinaturas/:id/pagar", limitar({ chave: "pagar", janelaMs: 10 * 60_000, maximo: 10 }), rota(async (req, res) => res.json(await financeiro.linkDePagamento(req.usuario, id(req.params.id)))));
router.post("/assinaturas/:id/cancelar", rota(async (req, res) => res.json(await financeiro.cancelar(req.usuario, id(req.params.id)))));
router.post("/assinaturas/:id/alterar-plano", rota(async (req, res) => res.json(await financeiro.alterarPlano(req.usuario, id(req.params.id), id(req.body?.planoId)))));

export default router;
