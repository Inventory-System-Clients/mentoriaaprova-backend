import crypto from "crypto";
import bcrypt from "bcryptjs";
import { Op } from "sequelize";
import { Usuario } from "../models/index.js";
import { assinarToken, esquecerUsuario } from "../middlewares/auth.js";
import { conferirSenhaWordpress } from "../utils/senhaWordpress.js";
import { erroHttp } from "../utils/http.js";

const MAX_FALHAS = 5;
const BLOQUEIO_MIN = 15;
const CUSTO_BCRYPT = 12;
const MSG_INVALIDO = "E-mail ou senha incorretos.";
// Hash de comparação para usuário inexistente (iguala o tempo de resposta).
const HASH_FICTICIO = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), CUSTO_BCRYPT);

export const validarSenhaNova = (senha) => {
  const s = String(senha || "");
  if (s.length < 8) throw erroHttp(422, "A senha precisa ter pelo menos 8 caracteres.");
  if (!/[A-Za-z]/.test(s) || !/\d/.test(s)) throw erroHttp(422, "Use letras e números na senha.");
  return s;
};

export const dadosPublicos = (u) => ({
  id: u.id,
  nome: u.nome,
  email: u.email,
  papel: u.papel,
  telefone: u.telefone,
  avatarUrl: u.avatarUrl,
  preferencias: u.preferencias,
  consentimentoLgpdEm: u.consentimentoLgpdEm,
});

export const login = async ({ email, senha }) => {
  const identificador = String(email || "").trim().toLowerCase();
  if (!identificador || !senha) throw erroHttp(422, "Informe e-mail e senha.");
  // Aceita também o login antigo do WordPress (muitos alunos lembram dele).
  const usuario = await Usuario.scope("comSenha").findOne({ where: { [Op.or]: [{ email: identificador }, { legadoLogin: identificador }] } });

  // Mesma resposta e tempo parecido para usuário inexistente (não revela quem tem conta).
  if (!usuario) {
    await bcrypt.compare(String(senha), HASH_FICTICIO);
    throw erroHttp(401, MSG_INVALIDO);
  }
  if (usuario.bloqueadoAte && usuario.bloqueadoAte > new Date()) {
    throw erroHttp(429, `Muitas tentativas erradas. Tente de novo em ${Math.ceil((usuario.bloqueadoAte - Date.now()) / 60000)} min ou redefina sua senha.`);
  }

  const ok = usuario.senhaFormato === "wordpress" ? conferirSenhaWordpress(senha, usuario.senhaHash) : await bcrypt.compare(senha, usuario.senhaHash);
  if (!ok) {
    const falhas = usuario.tentativasLogin + 1;
    await usuario.update({ tentativasLogin: falhas >= MAX_FALHAS ? 0 : falhas, bloqueadoAte: falhas >= MAX_FALHAS ? new Date(Date.now() + BLOQUEIO_MIN * 60000) : null });
    throw erroHttp(401, MSG_INVALIDO);
  }
  if (usuario.status !== "ativo") throw erroHttp(403, "Seu acesso está bloqueado. Fale com a equipe da Mentoria Aprova.");

  const mudancas = { tentativasLogin: 0, bloqueadoAte: null, ultimoAcessoEm: new Date() };
  // Hash do WordPress vira bcrypt nosso no primeiro login (a senha continua a mesma para o aluno).
  if (usuario.senhaFormato === "wordpress") Object.assign(mudancas, { senhaHash: await bcrypt.hash(senha, CUSTO_BCRYPT), senhaFormato: "bcrypt" });
  await usuario.update(mudancas);
  return { token: assinarToken(usuario), usuario: dadosPublicos(usuario) };
};

export const trocarSenha = async (usuarioId, { senhaAtual, senhaNova }) => {
  const usuario = await Usuario.scope("comSenha").findByPk(usuarioId);
  const ok = usuario.senhaFormato === "wordpress" ? conferirSenhaWordpress(senhaAtual, usuario.senhaHash) : await bcrypt.compare(String(senhaAtual || ""), usuario.senhaHash);
  if (!ok) throw erroHttp(422, "A senha atual não confere.");
  await usuario.update({ senhaHash: await bcrypt.hash(validarSenhaNova(senhaNova), CUSTO_BCRYPT), senhaFormato: "bcrypt", versaoSessao: usuario.versaoSessao + 1 });
  esquecerUsuario(usuario.id);
  return { token: assinarToken(usuario) };
};

// Link de redefinição (gerado pela equipe ou pelo fluxo de e-mail, quando configurado).
// Só o SHA-256 do token fica no banco; vale 2 horas e uma única vez.
export const gerarTokenRedefinicao = async (usuarioId) => {
  const token = crypto.randomBytes(32).toString("base64url");
  await Usuario.update(
    { resetSenhaHash: crypto.createHash("sha256").update(token).digest("hex"), resetSenhaExpira: new Date(Date.now() + 2 * 3600_000) },
    { where: { id: usuarioId } },
  );
  return token;
};

export const redefinirSenha = async ({ token, senhaNova }) => {
  const hash = crypto.createHash("sha256").update(String(token || "")).digest("hex");
  const usuario = await Usuario.scope("comSenha").findOne({ where: { resetSenhaHash: hash, resetSenhaExpira: { [Op.gt]: new Date() } } });
  if (!usuario) throw erroHttp(400, "Link inválido ou expirado. Peça um novo à equipe.");
  await usuario.update({
    senhaHash: await bcrypt.hash(validarSenhaNova(senhaNova), CUSTO_BCRYPT),
    senhaFormato: "bcrypt",
    resetSenhaHash: null,
    resetSenhaExpira: null,
    tentativasLogin: 0,
    bloqueadoAte: null,
    versaoSessao: usuario.versaoSessao + 1,
  });
  esquecerUsuario(usuario.id);
  return { ok: true };
};

export const hashSenha = (senha) => bcrypt.hash(validarSenhaNova(senha), CUSTO_BCRYPT);
