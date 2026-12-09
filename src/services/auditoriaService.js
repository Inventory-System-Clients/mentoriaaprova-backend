import { LogAuditoria } from "../models/index.js";

// Registro de alterações importantes. Nunca derruba a operação principal.
const CAMPOS_SENSIVEIS = /senha|password|token|secret|chave|key|cpf/i;

const limpar = (obj) => {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(limpar);
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, CAMPOS_SENSIVEIS.test(k) ? "[omitido]" : limpar(v)]));
};

export const auditar = (req, acao, entidade, entidadeId, detalhes = {}) =>
  LogAuditoria.create({
    usuarioId: req?.usuario?.id ?? null,
    acao,
    entidade,
    entidadeId: entidadeId == null ? null : String(entidadeId),
    detalhes: limpar(detalhes),
    ip: req?.ip?.slice(0, 64),
    userAgent: req?.get?.("user-agent")?.slice(0, 300),
  }).catch((erro) => console.error("[auditoria]", erro.message));
