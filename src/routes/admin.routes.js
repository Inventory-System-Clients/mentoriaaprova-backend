import { Router } from "express";
import { Op } from "sequelize";
import { rota, erroHttp, paginacao, respostaPaginada } from "../utils/http.js";
import { autenticar, exigir, somenteEquipe } from "../middlewares/auth.js";
import * as admin from "../services/adminService.js";
import * as config from "../services/configuracaoService.js";
import * as mentoriaAdmin from "../services/mentoriaAdminService.js";
import * as whatsapp from "../services/whatsapp/fila.js";
import * as evolution from "../services/whatsapp/evolution.js";
import { daEquipe as duvidas } from "../services/duvidaService.js";
import { rankingDaMentoria } from "../services/rankingMentoriaService.js";
import * as financeiro from "../services/financeiroService.js";
import * as mp from "../services/pagamentos/mercadoPago.js";
import * as sumupApi from "../services/pagamentos/sumup.js";
import { sincronizar, sincronizacaoEmAndamento } from "../services/legado/importador.js";
import { legadoConfigurado } from "../services/legado/cliente.js";
import { auditar } from "../services/auditoriaService.js";
import { montarTrilha } from "../services/progressaoService.js";
import { Mentoria, SincronizacaoLegado, LogAuditoria, Usuario, QuestaoReporte, Questao } from "../models/index.js";
import { env } from "../config/env.js";

const router = Router();
router.use(autenticar, somenteEquipe);

const id = (v) => {
  const n = Number.parseInt(v, 10);
  if (!Number.isInteger(n) || n <= 0) throw erroHttp(400, "Identificador inválido.");
  return n;
};

// --------------------------------------------------------------- indicadores
router.get("/dashboard", exigir("relatorios:ver"), rota(async (_req, res) => res.json(await admin.dashboard())));
router.get("/risco", exigir("alunos:ver"), rota(async (_req, res) => res.json(await admin.alunosEmRisco())));
router.get("/gargalos", exigir("relatorios:ver"), rota(async (_req, res) => res.json(await admin.gargalos(50))));

// -------------------------------------------------------------------- alunos
router.get("/alunos", exigir("alunos:ver"), rota(async (req, res) => res.json(await admin.listarAlunos(req.query, req.usuario))));
router.get("/alunos/:id", exigir("alunos:ver"), rota(async (req, res) => res.json(await admin.detalheAluno(id(req.params.id), req.usuario))));
router.post("/alunos", exigir("alunos:editar"), rota(async (req, res) => {
  const usuario = await admin.criarAluno(req.body || {}, req.usuario);
  auditar(req, "CRIAR_ALUNO", "Usuario", usuario.id, { email: usuario.email, mentorias: req.body?.mentoriaIds });
  res.status(201).json({ id: usuario.id });
}));
router.put("/alunos/:id", exigir("alunos:editar"), rota(async (req, res) => {
  const { usuario, alterados } = await admin.atualizarAluno(id(req.params.id), req.body || {}, req.usuario);
  auditar(req, "EDITAR_ALUNO", "Usuario", usuario.id, { campos: alterados, senhaTrocada: Boolean(req.body?.senha) });
  res.json({ ok: true });
}));
router.post("/alunos/:id/status", exigir("alunos:editar"), rota(async (req, res) => {
  const u = await admin.alterarStatusAluno(id(req.params.id), req.body?.status, req.usuario);
  auditar(req, req.body?.status === "bloqueado" ? "BLOQUEAR_ALUNO" : "DESBLOQUEAR_ALUNO", "Usuario", u.id, { motivo: req.body?.motivo });
  res.json({ ok: true });
}));
router.post("/alunos/:id/link-senha", exigir("alunos:editar"), rota(async (req, res) => {
  const r = await admin.linkRedefinicao(id(req.params.id), env.frontendUrls[0] || "", req.usuario);
  auditar(req, "GERAR_LINK_SENHA", "Usuario", req.params.id);
  res.json(r);
}));
router.post("/alunos/:id/matriculas", exigir("alunos:editar"), rota(async (req, res) => {
  const m = await admin.salvarMatricula(id(req.params.id), { ...req.body, mentoriaId: id(req.body?.mentoriaId) });
  auditar(req, "SALVAR_MATRICULA", "Usuario", req.params.id, { mentoriaId: m.mentoriaId, status: m.status, dataFim: m.dataFim });
  res.json(m);
}));
router.post("/alunos/:id/ciclos/:cicloId", exigir("alunos:editar"), rota(async (req, res) => {
  const p = await admin.acaoNoCiclo(id(req.params.id), id(req.params.cicloId), req.body?.acao, req.body?.observacao);
  auditar(req, `CICLO_${String(req.body?.acao).toUpperCase()}`, "Usuario", req.params.id, { cicloId: p.cicloId, observacao: req.body?.observacao });
  res.json(p);
}));
router.get("/alunos/:id/trilha/:mentoriaId", exigir("alunos:ver"), rota(async (req, res) => res.json(await montarTrilha(id(req.params.id), id(req.params.mentoriaId)))));
router.post("/alunos/:id/observacoes", exigir("alunos:editar"), rota(async (req, res) => res.status(201).json(await admin.adicionarObservacao(id(req.params.id), req.usuario.id, req.body?.texto))));
router.post("/comunicados", exigir("comunicacao:enviar"), rota(async (req, res) => {
  const r = await admin.enviarComunicado(req.body || {});
  auditar(req, "ENVIAR_COMUNICADO", "Notificacao", null, { titulo: req.body?.titulo, enviados: r.enviados, mentoriaId: req.body?.mentoriaId });
  res.json(r);
}));

// ----------------------------------------------------------------- mentorias
router.get("/mentorias", exigir("mentorias:ver"), rota(async (_req, res) => res.json(await admin.listarMentorias())));
router.post("/mentorias", exigir("mentorias:editar"), rota(async (req, res) => {
  const m = await mentoriaAdmin.criarMentoria(req.body);
  auditar(req, "CRIAR_MENTORIA", "Mentoria", m.id, { nome: m.nome, status: m.status });
  res.status(201).json(m);
}));
router.put("/mentorias/:id", exigir("mentorias:editar"), rota(async (req, res) => {
  const { mentoria, antes } = await mentoriaAdmin.editarMentoria(id(req.params.id), req.body);
  auditar(req, "EDITAR_MENTORIA", "Mentoria", mentoria.id, { antes, depois: { nome: mentoria.nome, status: mentoria.status } });
  res.json(mentoria);
}));
// Regras próprias da mentoria (a sincronização não toca).
router.put("/mentorias/:id/regras", exigir("mentorias:editar"), rota(async (req, res) => {
  const mentoria = await Mentoria.findByPk(id(req.params.id));
  if (!mentoria) throw erroHttp(404, "Mentoria não encontrada.");
  const regras = config.validarRegrasMentoria(req.body || {});
  const antes = mentoria.regras;
  await mentoria.update({ regras });
  auditar(req, "REGRAS_MENTORIA", "Mentoria", mentoria.id, { antes, depois: regras });
  res.json(mentoria);
}));

router.get("/mentorias/:id", exigir("mentorias:ver"), rota(async (req, res) => res.json(await mentoriaAdmin.detalhe(id(req.params.id)))));
router.put("/mentorias/:id/apresentacao", exigir("mentorias:editar"), rota(async (req, res) => {
  const m = await mentoriaAdmin.salvarApresentacao(id(req.params.id), req.body);
  auditar(req, "APRESENTACAO_MENTORIA", "Mentoria", m.id, { video: m.videoApresentacao, perguntas: (m.faq || []).length });
  res.json({ ok: true, videoApresentacao: m.videoApresentacao });
}));
router.get("/mentorias/:id/estrutura", exigir("mentorias:ver"), rota(async (req, res) => res.json(await mentoriaAdmin.estrutura(id(req.params.id)))));
router.get("/mentorias/:id/videoaulas", exigir("mentorias:ver"), rota(async (req, res) => res.json(await mentoriaAdmin.videoaulas(id(req.params.id)))));
router.get("/mentorias/:id/desempenho", exigir("relatorios:ver"), rota(async (req, res) => res.json(await mentoriaAdmin.desempenho(id(req.params.id)))));
router.put("/aulas/:id", exigir("mentorias:editar"), rota(async (req, res) => {
  const { aula, antes } = await mentoriaAdmin.editarAula(id(req.params.id), req.body);
  auditar(req, "EDITAR_AULA", "Aula", aula.id, { antes, depois: { titulo: aula.titulo, videoId: aula.videoId } });
  res.json(aula);
}));
// Estrutura editável: metas, etapas (ciclos) e videoaulas.
router.get("/catalogo/disciplinas", exigir("mentorias:ver"), rota(async (_req, res) => res.json(await mentoriaAdmin.catalogo.disciplinas())));
router.get("/catalogo/disciplinas/:id/conteudos", exigir("mentorias:ver"), rota(async (req, res) => res.json(await mentoriaAdmin.catalogo.conteudos(id(req.params.id)))));
router.post("/mentorias/:id/metas", exigir("mentorias:editar"), rota(async (req, res) => {
  const meta = await mentoriaAdmin.metas.criar(id(req.params.id), req.body);
  auditar(req, "CRIAR_META", "Meta", meta.id, { mentoriaId: meta.mentoriaId, titulo: meta.titulo });
  res.status(201).json(meta);
}));
router.put("/mentorias/:id/metas/ordem", exigir("mentorias:editar"), rota(async (req, res) => {
  await mentoriaAdmin.metas.ordenar(id(req.params.id), req.body?.ids);
  auditar(req, "ORDENAR_METAS", "Mentoria", req.params.id, { ids: req.body?.ids });
  res.json({ ok: true });
}));
router.put("/mentorias/:id/metas/:metaId", exigir("mentorias:editar"), rota(async (req, res) => {
  const { meta, antes } = await mentoriaAdmin.metas.editar(id(req.params.id), id(req.params.metaId), req.body);
  auditar(req, "EDITAR_META", "Meta", meta.id, { antes, depois: { titulo: meta.titulo, descricao: meta.descricao } });
  res.json(meta);
}));
router.delete("/mentorias/:id/metas/:metaId", exigir("mentorias:editar"), rota(async (req, res) => {
  const meta = await mentoriaAdmin.metas.remover(id(req.params.id), id(req.params.metaId));
  auditar(req, "REMOVER_META", "Meta", meta.id, { mentoriaId: meta.mentoriaId, titulo: meta.titulo });
  res.json({ ok: true });
}));
router.put("/mentorias/:id/metas/:metaId/etapas/ordem", exigir("mentorias:editar"), rota(async (req, res) => {
  await mentoriaAdmin.etapas.ordenar(id(req.params.id), id(req.params.metaId), req.body?.ids);
  auditar(req, "ORDENAR_ETAPAS", "Meta", req.params.metaId, { ids: req.body?.ids });
  res.json({ ok: true });
}));
router.post("/mentorias/:id/etapas", exigir("mentorias:editar"), rota(async (req, res) => {
  const r = await mentoriaAdmin.etapas.criar(id(req.params.id), req.body);
  auditar(req, "CRIAR_ETAPA", "Ciclo", r.ciclo.id, { mentoriaId: r.ciclo.mentoriaId, metaId: r.ciclo.metaId, disciplinaId: r.ciclo.disciplinaId });
  res.status(201).json(r);
}));
router.put("/mentorias/:id/etapas/:cicloId", exigir("mentorias:editar"), rota(async (req, res) => {
  const { ciclo, antes } = await mentoriaAdmin.etapas.editar(id(req.params.id), id(req.params.cicloId), req.body);
  auditar(req, "EDITAR_ETAPA", "Ciclo", ciclo.id, { antes, depois: { titulo: ciclo.titulo, tipo: ciclo.tipo, disciplinaId: ciclo.disciplinaId, questoesPrevistas: ciclo.questoesPrevistas } });
  res.json(ciclo);
}));
router.delete("/mentorias/:id/etapas/:cicloId", exigir("mentorias:editar"), rota(async (req, res) => {
  const ciclo = await mentoriaAdmin.etapas.remover(id(req.params.id), id(req.params.cicloId));
  auditar(req, "REMOVER_ETAPA", "Ciclo", ciclo.id, { mentoriaId: ciclo.mentoriaId, metaId: ciclo.metaId });
  res.json({ ok: true });
}));
router.post("/mentorias/:id/grupos", exigir("mentorias:editar"), rota(async (req, res) => {
  const g = await mentoriaAdmin.grupos.criar(id(req.params.id), req.body);
  auditar(req, "CRIAR_GRUPO_AULAS", "Recurso", g.id, { mentoriaId: req.params.id, titulo: g.titulo, tipo: g.tipo });
  res.status(201).json(g);
}));
router.put("/mentorias/:id/grupos/:recursoId", exigir("mentorias:editar"), rota(async (req, res) => {
  const { recurso, antes } = await mentoriaAdmin.grupos.editar(id(req.params.id), id(req.params.recursoId), req.body);
  auditar(req, "EDITAR_GRUPO_AULAS", "Recurso", recurso.id, { antes, depois: { titulo: recurso.titulo, status: recurso.status } });
  res.json(recurso);
}));
router.delete("/mentorias/:id/grupos/:recursoId", exigir("mentorias:editar"), rota(async (req, res) => {
  const recurso = await mentoriaAdmin.grupos.remover(id(req.params.id), id(req.params.recursoId));
  auditar(req, "REMOVER_GRUPO_AULAS", "Recurso", recurso.id, { titulo: recurso.titulo });
  res.json({ ok: true });
}));
router.post("/mentorias/:id/grupos/:recursoId/aulas", exigir("mentorias:editar"), rota(async (req, res) => {
  const aula = await mentoriaAdmin.criarAula(id(req.params.id), id(req.params.recursoId), req.body);
  auditar(req, "CRIAR_AULA", "Aula", aula.id, { recursoId: aula.recursoId, titulo: aula.titulo, videoId: aula.videoId });
  res.status(201).json(aula);
}));
router.put("/mentorias/:id/grupos/:recursoId/aulas/ordem", exigir("mentorias:editar"), rota(async (req, res) => {
  await mentoriaAdmin.ordenarAulas(id(req.params.id), id(req.params.recursoId), req.body?.ids);
  auditar(req, "ORDENAR_AULAS", "Recurso", req.params.recursoId, { ids: req.body?.ids });
  res.json({ ok: true });
}));
router.delete("/mentorias/:id/aulas/:aulaId", exigir("mentorias:editar"), rota(async (req, res) => {
  const aula = await mentoriaAdmin.removerAula(id(req.params.id), id(req.params.aulaId));
  auditar(req, "REMOVER_AULA", "Aula", aula.id, { titulo: aula.titulo });
  res.json({ ok: true });
}));
router.get("/mentorias/:id/ao-vivo", exigir("mentorias:ver"), rota(async (req, res) => res.json(await mentoriaAdmin.aoVivo.listar(id(req.params.id)))));
router.post("/mentorias/:id/ao-vivo", exigir("mentorias:editar"), rota(async (req, res) => {
  const a = await mentoriaAdmin.aoVivo.criar(id(req.params.id), req.body);
  auditar(req, "CRIAR_AULA_AO_VIVO", "AulaAoVivo", a.id, { mentoriaId: a.mentoriaId, titulo: a.titulo });
  res.status(201).json(a);
}));
router.put("/mentorias/:id/ao-vivo/:aoVivoId", exigir("mentorias:editar"), rota(async (req, res) => {
  const a = await mentoriaAdmin.aoVivo.editar(id(req.params.id), id(req.params.aoVivoId), req.body);
  auditar(req, "EDITAR_AULA_AO_VIVO", "AulaAoVivo", a.id, { titulo: a.titulo });
  res.json(a);
}));
router.delete("/mentorias/:id/ao-vivo/:aoVivoId", exigir("mentorias:editar"), rota(async (req, res) => {
  const a = await mentoriaAdmin.aoVivo.remover(id(req.params.id), id(req.params.aoVivoId));
  auditar(req, "REMOVER_AULA_AO_VIVO", "AulaAoVivo", a.id, { titulo: a.titulo });
  res.json({ ok: true });
}));

router.get("/mentorias/:id/ranking", exigir("relatorios:ver"), rota(async (req, res) => {
  const r = await rankingDaMentoria(id(req.params.id));
  res.json({ ...r, lista: r.lista.map(({ id: uid, nome, posicao, pontos, partes, minutos, diasAtivos, provas, aprovacoes, acertos, duvidas: d, resumos }) => ({ id: uid, nome, posicao, pontos, partes, minutos, diasAtivos, provas, aprovacoes, acertos, duvidas: d, resumos })) });
}));

// ------------------------------------------------------------------- dúvidas
router.get("/duvidas", exigir("duvidas:ver"), rota(async (req, res) => res.json(await duvidas.listar(req.query))));
router.get("/duvidas/contagem", exigir("duvidas:ver"), rota(async (_req, res) => res.json({ abertas: await duvidas.contagem() })));
router.post("/duvidas/:id/responder", exigir("duvidas:responder"), rota(async (req, res) => {
  const d = await duvidas.responder(id(req.params.id), req.usuario, req.body?.resposta);
  auditar(req, "RESPONDER_DUVIDA", "Duvida", d.id, { usuarioId: d.usuarioId });
  res.json(d);
}));
router.post("/duvidas/:id/arquivar", exigir("duvidas:responder"), rota(async (req, res) => res.json(await duvidas.arquivar(id(req.params.id)))));

// ------------------------------------------------------------------ whatsapp
router.get("/whatsapp", exigir("comunicacao:ver"), rota(async (_req, res) => {
  const [credenciais, resumo, regras] = await Promise.all([evolution.statusCredenciais(), whatsapp.resumo(), config.lerGrupo("whatsapp")]);
  res.json({ credenciais, resumo, regras });
}));
router.put("/whatsapp/credenciais", exigir("configuracoes:editar"), rota(async (req, res) => {
  const r = await evolution.salvarCredenciais(req.body || {}, req.usuario.id);
  auditar(req, "CREDENCIAIS_WHATSAPP", "Configuracao", "whatsapp", { url: r.url, instancia: r.instancia, chaveTrocada: Boolean(req.body?.apiKey) });
  res.json(r);
}));
router.get("/whatsapp/conexao", exigir("comunicacao:ver"), rota(async (_req, res) => res.json(await evolution.estadoConexao())));
router.get("/whatsapp/previa", exigir("comunicacao:ver"), rota(async (_req, res) => res.json(await whatsapp.planejar())));
router.get("/whatsapp/mensagens", exigir("comunicacao:ver"), rota(async (req, res) => res.json(await whatsapp.listar(req.query))));
router.post("/whatsapp/teste", exigir("comunicacao:enviar"), rota(async (req, res) => {
  const m = await whatsapp.testar(req.body || {}, req.usuario.id);
  auditar(req, "WHATSAPP_TESTE", "MensagemWhatsapp", m.id, { telefone: `…${m.telefone.slice(-4)}` });
  res.json({ ok: true });
}));
router.post("/whatsapp/processar", exigir("comunicacao:enviar"), rota(async (req, res) => {
  auditar(req, "WHATSAPP_PROCESSAR", "MensagemWhatsapp", null, {});
  res.json(await whatsapp.ciclo({ forcar: true }));
}));
router.post("/whatsapp/mensagens/:id/:acao", exigir("comunicacao:enviar"), rota(async (req, res) => res.json(await whatsapp.acaoMensagem(id(req.params.id), req.params.acao))));

// ------------------------------------------------------------- configurações
router.get("/configuracoes", exigir("configuracoes:ver"), rota(async (_req, res) => res.json(await config.lerTodas())));
router.put("/configuracoes/:grupo", exigir("configuracoes:editar"), rota(async (req, res) => {
  const antes = await config.lerGrupo(req.params.grupo);
  const depois = await config.salvarGrupo(req.params.grupo, req.body || {}, req.usuario.id);
  auditar(req, "CONFIGURACAO", "Configuracao", req.params.grupo, { antes, depois });
  res.json(depois);
}));

// ---------------------------------------------------------------- financeiro
router.get("/financeiro/credenciais", exigir("financeiro:ver"), rota(async (_req, res) => res.json({ ...(await mp.statusCredenciais()), webhookUrl: `${env.publicApiUrl || ""}/api/webhooks/mercadopago` })));
router.put("/financeiro/credenciais", exigir("configuracoes:editar"), rota(async (req, res) => {
  const r = await mp.salvarCredenciais(req.body || {}, req.usuario.id);
  auditar(req, "CREDENCIAIS_PAGAMENTO", "Configuracao", "mercadopago", { accessTokenTrocado: Boolean(req.body?.accessToken), segredoTrocado: Boolean(req.body?.webhookSecret) });
  res.json(r);
}));
router.get("/financeiro/sumup", exigir("financeiro:ver"), rota(async (_req, res) => res.json({ ...(await sumupApi.statusCredenciais()), webhookUrl: `${env.publicApiUrl || ""}/api/webhooks/sumup`, provedor: (await config.lerGrupo("pagamentos")).provedor })));
router.post("/financeiro/sumup/testar", exigir("financeiro:ver"), rota(async (_req, res) => res.json(await sumupApi.testarConexao())));
router.put("/financeiro/sumup", exigir("configuracoes:editar"), rota(async (req, res) => {
  const r = await sumupApi.salvarCredenciais(req.body || {}, req.usuario.id);
  auditar(req, "CREDENCIAIS_PAGAMENTO", "Configuracao", "sumup", { chaveTrocada: Boolean(req.body?.apiKey), merchantCode: r.merchantCode });
  // Se o Mercado Pago nem está configurado, a SumUp passa a ser o banco das vendas.
  let provedor = (await config.lerGrupo("pagamentos")).provedor;
  if (provedor !== "sumup" && !(await mp.statusCredenciais()).configurado) {
    await config.salvarGrupo("pagamentos", { provedor: "sumup" }, req.usuario.id);
    auditar(req, "CONFIGURACAO", "Configuracao", "pagamentos", { antes: { provedor }, depois: { provedor: "sumup" } });
    provedor = "sumup";
  }
  res.json({ ...r, provedor });
}));
router.get("/planos", exigir("financeiro:ver"), rota(async (_req, res) => res.json(await financeiro.planos.listar(false))));
router.post("/planos", exigir("financeiro:editar"), rota(async (req, res) => {
  const p = await financeiro.planos.criar(req.body || {});
  auditar(req, "CRIAR_PLANO", "Plano", p.id, { nome: p.nome, valorCentavos: p.valorCentavos });
  res.status(201).json(p);
}));
router.put("/planos/:id", exigir("financeiro:editar"), rota(async (req, res) => {
  const p = await financeiro.planos.atualizar(id(req.params.id), req.body || {});
  auditar(req, "EDITAR_PLANO", "Plano", p.id, { nome: p.nome, valorCentavos: p.valorCentavos, ativo: p.ativo });
  res.json(p);
}));
router.get("/cupons", exigir("financeiro:ver"), rota(async (_req, res) => res.json(await financeiro.cupons.listar())));
router.post("/cupons", exigir("financeiro:editar"), rota(async (req, res) => res.status(201).json(await financeiro.cupons.salvar(req.body || {}))));
router.put("/cupons/:id", exigir("financeiro:editar"), rota(async (req, res) => res.json(await financeiro.cupons.salvar(req.body || {}, id(req.params.id)))));
router.get("/assinaturas", exigir("financeiro:ver"), rota(async (req, res) => res.json(await financeiro.listarAssinaturas(req.query))));
router.get("/pagamentos", exigir("financeiro:ver"), rota(async (req, res) => res.json(await financeiro.listarPagamentos(req.query))));
router.get("/cobrancas", exigir("financeiro:ver"), rota(async (req, res) => res.json(await financeiro.listarCobrancas(req.query))));
router.post("/cobrancas/rotina", exigir("financeiro:editar"), rota(async (req, res) => {
  auditar(req, "ROTINA_COBRANCA", "Assinatura", null, {});
  res.json(await financeiro.rotinaCobranca());
}));
// Link de pagamento para a equipe mandar ao aluno (venda pelo WhatsApp/comercial).
router.post("/alunos/:id/link-pagamento", exigir("alunos:editar"), rota(async (req, res) => {
  const aluno = await Usuario.findByPk(id(req.params.id));
  if (!aluno || aluno.papel !== "ALUNO") throw erroHttp(404, "Aluno não encontrado.");
  const r = await financeiro.assinar(aluno, { planoId: id(req.body?.planoId), forma: req.body?.forma, cupom: req.body?.cupom }, { criadaPor: req.usuario.id });
  auditar(req, "LINK_PAGAMENTO", "Usuario", aluno.id, { planoId: req.body?.planoId, forma: req.body?.forma, assinaturaId: r.assinaturaId });
  res.json(r);
}));
router.post("/assinaturas/:id/cancelar", exigir("financeiro:editar"), rota(async (req, res) => {
  const a = await financeiro.cancelar(req.usuario, id(req.params.id), { comoEquipe: true });
  auditar(req, "CANCELAR_ASSINATURA", "Assinatura", a.id, {});
  res.json(a);
}));

// --------------------------------------------------- questões reportadas
router.get("/reportes", exigir("questoes:ver"), rota(async (req, res) => {
  const pg = paginacao(req.query);
  res.json(respostaPaginada(await QuestaoReporte.findAndCountAll({ where: { status: req.query.status || "pendente" }, order: [["createdAt", "DESC"]], limit: pg.limit, offset: pg.offset }), pg));
}));
router.get("/questoes/:id", exigir("questoes:ver"), rota(async (req, res) => res.json(await Questao.scope("comGabarito").findByPk(id(req.params.id)))));
router.put("/reportes/:id", exigir("questoes:editar"), rota(async (req, res) => {
  const r = await QuestaoReporte.findByPk(id(req.params.id));
  if (!r) throw erroHttp(404, "Reporte não encontrado.");
  if (!["pendente", "analise", "corrigido", "descartado"].includes(req.body?.status)) throw erroHttp(422, "Status inválido.");
  await r.update({ status: req.body.status });
  res.json(r);
}));

// ------------------------------------------------------------ sistema antigo
router.get("/legado", exigir("configuracoes:ver"), rota(async (_req, res) => res.json({
  configurado: legadoConfigurado(),
  url: env.legado.url,
  intervaloMinutos: env.legado.intervaloMin,
  emAndamento: sincronizacaoEmAndamento(),
  historico: await SincronizacaoLegado.findAll({ order: [["inicio", "DESC"]], limit: 20 }),
})));
router.post("/legado/sincronizar", exigir("configuracoes:editar"), rota(async (req, res) => {
  if (sincronizacaoEmAndamento()) return res.status(409).json({ error: "Já existe uma sincronização em andamento." });
  auditar(req, "SINCRONIZAR_LEGADO", "SincronizacaoLegado", null, { completo: Boolean(req.body?.completo) });
  // Roda em segundo plano; o painel acompanha pelo histórico.
  sincronizar({ completo: Boolean(req.body?.completo), origem: "painel" }).catch((e) => console.error("[legado]", e.message));
  return res.status(202).json({ iniciado: true });
}));

// ----------------------------------------------------------------- auditoria
router.get("/auditoria", exigir("configuracoes:ver"), rota(async (req, res) => {
  const pg = paginacao(req.query, { padrao: 30 });
  const where = {};
  if (req.query.entidade) where.entidade = req.query.entidade;
  if (req.query.acao) where.acao = { [Op.iLike]: `%${req.query.acao}%` };
  res.json(respostaPaginada(await LogAuditoria.findAndCountAll({ where, include: [{ model: Usuario, attributes: ["id", "nome"] }], order: [["createdAt", "DESC"]], limit: pg.limit, offset: pg.offset }), pg));
}));

export default router;
