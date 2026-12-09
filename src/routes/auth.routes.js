import { Router } from "express";
import { rota } from "../utils/http.js";
import { autenticar } from "../middlewares/auth.js";
import { limitar } from "../middlewares/limite.js";
import * as auth from "../services/authService.js";
import { Usuario } from "../models/index.js";
import { lerGrupo } from "../services/configuracaoService.js";

const router = Router();
const limiteLogin = limitar({ chave: "login", janelaMs: 15 * 60_000, maximo: 20, mensagem: "Muitas tentativas de login. Aguarde alguns minutos." });

router.post("/login", limiteLogin, rota(async (req, res) => res.json(await auth.login(req.body || {}))));

router.post("/redefinir-senha", limitar({ chave: "reset", janelaMs: 15 * 60_000, maximo: 10 }), rota(async (req, res) => res.json(await auth.redefinirSenha(req.body || {}))));

// Contato de suporte para "esqueci minha senha" (o envio automático por e-mail
// entra quando um provedor de e-mail for configurado).
router.get("/suporte", rota(async (_req, res) => {
  const p = await lerGrupo("plataforma");
  res.json({ nome: p.nome, emailSuporte: p.emailSuporte, whatsappSuporte: p.whatsappSuporte });
}));

router.get("/me", autenticar, rota(async (req, res) => res.json(auth.dadosPublicos(await Usuario.findByPk(req.usuario.id)))));

router.post("/senha", autenticar, rota(async (req, res) => res.json(await auth.trocarSenha(req.usuario.id, req.body || {}))));

export default router;
