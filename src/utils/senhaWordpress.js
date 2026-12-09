import crypto from "crypto";
import bcrypt from "bcryptjs";

// Confere senhas com os hashes do WordPress, para o aluno migrado entrar com a
// mesma senha de sempre. No primeiro login certo, o hash é trocado por bcrypt
// nosso (ver authService) e o formato antigo deixa de ser usado.
//
// Formatos suportados:
//  - "$wp$2y$..."  WordPress 6.8+: bcrypt sobre HMAC-SHA384(senha, "wp-sha384"), em base64.
//  - "$2y$/$2a$"   bcrypt puro (plugins).
//  - "$P$"/"$H$"   phpass portable (WordPress até 6.7).
//  - 32 hex        MD5 puro (contas muito antigas).

const ITOA64 = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

const encode64 = (input, count) => {
  let output = "";
  let i = 0;
  do {
    let value = input[i++];
    output += ITOA64[value & 0x3f];
    if (i < count) value |= input[i] << 8;
    output += ITOA64[(value >> 6) & 0x3f];
    if (i++ >= count) break;
    if (i < count) value |= input[i] << 16;
    output += ITOA64[(value >> 12) & 0x3f];
    if (i++ >= count) break;
    output += ITOA64[(value >> 18) & 0x3f];
  } while (i < count);
  return output;
};

const phpassCripta = (senha, configuracao) => {
  const countLog2 = ITOA64.indexOf(configuracao[3]);
  if (countLog2 < 7 || countLog2 > 30) return null;
  const salt = configuracao.substring(4, 12);
  if (salt.length !== 8) return null;
  let count = 1 << countLog2;
  const senhaBuf = Buffer.from(senha, "utf8");
  let hash = crypto.createHash("md5").update(Buffer.concat([Buffer.from(salt, "binary"), senhaBuf])).digest();
  do {
    hash = crypto.createHash("md5").update(Buffer.concat([hash, senhaBuf])).digest();
  } while (--count);
  return configuracao.substring(0, 12) + encode64(hash, 16);
};

const iguais = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export const conferirSenhaWordpress = (senha, hash) => {
  if (!senha || !hash) return false;
  if (hash.startsWith("$wp$")) {
    const pre = crypto.createHmac("sha384", "wp-sha384").update(senha.trim()).digest("base64");
    return bcrypt.compareSync(pre, hash.slice(3).replace(/^\$2y\$/, "$2a$"));
  }
  if (/^\$2[aby]\$/.test(hash)) return bcrypt.compareSync(senha, hash.replace(/^\$2y\$/, "$2a$"));
  if (hash.startsWith("$P$") || hash.startsWith("$H$")) {
    const calculado = phpassCripta(senha, hash);
    return Boolean(calculado) && iguais(calculado, hash);
  }
  if (/^[a-f0-9]{32}$/i.test(hash)) return iguais(crypto.createHash("md5").update(senha).digest("hex"), hash.toLowerCase());
  return false;
};

export const ehHashWordpress = (hash) => /^(\$wp\$|\$P\$|\$H\$|\$2y\$)/.test(String(hash || "")) || /^[a-f0-9]{32}$/i.test(String(hash || ""));
