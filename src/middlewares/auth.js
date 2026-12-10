import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { Usuario } from "../models/index.js";

// RBAC: permissões por papel. "*" = tudo; "recurso:*" = qualquer ação no recurso.
export const PERMISSOES = {
  ADMIN: ["*"],
  GESTOR: ["alunos:*", "mentorias:*", "questoes:*", "relatorios:ver", "financeiro:ver", "financeiro:editar", "comunicacao:*", "configuracoes:ver", "duvidas:*"],
  PROFESSOR: ["mentorias:ver", "mentorias:editar", "questoes:*", "relatorios:ver", "alunos:ver", "duvidas:*"],
  ATENDENTE: ["alunos:ver", "alunos:editar", "financeiro:ver", "comunicacao:*", "mentorias:ver", "duvidas:*"],
  ALUNO: [],
};

export const pode = (papel, permissao) => {
  const lista = PERMISSOES[papel] || [];
  const [recurso] = permissao.split(":");
  return lista.includes("*") || lista.includes(permissao) || lista.includes(`${recurso}:*`);
};

export const assinarToken = (usuario) =>
  jwt.sign({ sub: usuario.id, papel: usuario.papel, v: usuario.versaoSessao }, env.jwtSecret, { expiresIn: env.jwtExpiraEm });

// Cache curto do usuário do token (evita 1 SELECT por requisição em rajadas).
const cache = new Map();
const TTL_MS = 15_000;
export const esquecerUsuario = (id) => cache.delete(id);

export const autenticar = async (req, res, next) => {
  const cabecalho = req.headers.authorization || "";
  const token = cabecalho.startsWith("Bearer ") ? cabecalho.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Faça login para continuar." });
  try {
    const dados = jwt.verify(token, env.jwtSecret);
    let usuario = cache.get(dados.sub);
    if (!usuario || usuario.ate < Date.now()) {
      const u = await Usuario.findByPk(dados.sub, { attributes: ["id", "nome", "email", "papel", "status", "versaoSessao"] });
      usuario = u ? { ...u.get({ plain: true }), ate: Date.now() + TTL_MS } : null;
      if (usuario) cache.set(dados.sub, usuario);
    }
    if (!usuario || usuario.status !== "ativo") return res.status(401).json({ error: "Acesso bloqueado. Fale com a equipe." });
    if (usuario.versaoSessao !== dados.v) return res.status(401).json({ error: "Sua sessão expirou. Entre novamente." });
    req.usuario = usuario;
    return next();
  } catch {
    return res.status(401).json({ error: "Sua sessão expirou. Entre novamente." });
  }
};

export const exigir = (permissao) => (req, res, next) =>
  req.usuario && pode(req.usuario.papel, permissao) ? next() : res.status(403).json({ error: "Você não tem permissão para esta ação." });

export const somenteEquipe = (req, res, next) =>
  req.usuario && req.usuario.papel !== "ALUNO" ? next() : res.status(403).json({ error: "Área restrita à equipe." });
