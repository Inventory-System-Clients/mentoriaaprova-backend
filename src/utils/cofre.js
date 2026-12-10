import crypto from "crypto";
import { env } from "../config/env.js";

// AES-256-GCM para credenciais de integrações guardadas no banco (tokens de
// gateway, WhatsApp etc.). A chave fica só na variável COFRE_CHAVE.
const MSG_CHAVE = "A variável COFRE_CHAVE do servidor está inválida: precisa ter 32 bytes em base64. Gere com: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"";

// Diz se a COFRE_CHAVE serve (usado no início do servidor para avisar no log).
export const cofreValido = () => Buffer.from(env.cofreChave || "", "base64").length === 32;

const chave = () => {
  const buf = Buffer.from(env.cofreChave || "", "base64");
  if (buf.length !== 32) {
    // status 500 com a causa: o painel mostra a mensagem em vez de "Erro interno".
    const e = new Error(MSG_CHAVE);
    e.status = 500;
    throw e;
  }
  return buf;
};

export const cifrar = (objeto) => {
  const iv = crypto.randomBytes(12);
  const cifra = crypto.createCipheriv("aes-256-gcm", chave(), iv);
  const dados = Buffer.concat([cifra.update(JSON.stringify(objeto), "utf8"), cifra.final()]);
  return [iv, cifra.getAuthTag(), dados].map((b) => b.toString("base64")).join(".");
};

export const decifrar = (texto) => {
  const [iv, tag, dados] = String(texto).split(".").map((p) => Buffer.from(p, "base64"));
  const decifra = crypto.createDecipheriv("aes-256-gcm", chave(), iv);
  decifra.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decifra.update(dados), decifra.final()]).toString("utf8"));
};

// Mostra só o fim de um segredo (ex.: "••••a1b2").
export const mascarar = (segredo) => (segredo ? `••••${String(segredo).slice(-4)}` : "");
