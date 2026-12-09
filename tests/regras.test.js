import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { conferirSenhaWordpress } from "../src/utils/senhaWordpress.js";
import { pode } from "../src/middlewares/auth.js";

// Testes sem banco: regras puras. Os módulos que importam models não entram aqui.

test("senha WordPress 6.8+ ($wp$ = bcrypt sobre HMAC-SHA384)", () => {
  const senha = "SenhaFicticia#2026";
  const pre = crypto.createHmac("sha384", "wp-sha384").update(senha).digest("base64");
  const hash = `$wp${bcrypt.hashSync(pre, 4).replace(/^\$2a\$/, "$2y$")}`;
  assert.equal(conferirSenhaWordpress(senha, hash), true);
  assert.equal(conferirSenhaWordpress("outra", hash), false);
});

test("hash phpass malformado ou vazio é recusado", () => {
  assert.equal(conferirSenhaWordpress("qualquer", "$P$Bcurto"), false);
  assert.equal(conferirSenhaWordpress("qualquer", ""), false);
  assert.equal(conferirSenhaWordpress("", "$P$B12345678abcdefghijklmnopqrstuv"), false);
});

test("senha MD5 de contas muito antigas", () => {
  assert.equal(conferirSenhaWordpress("abc123", crypto.createHash("md5").update("abc123").digest("hex")), true);
  assert.equal(conferirSenhaWordpress("abc124", crypto.createHash("md5").update("abc123").digest("hex")), false);
});

test("RBAC: permissões por papel", () => {
  assert.equal(pode("ADMIN", "configuracoes:editar"), true);
  assert.equal(pode("GESTOR", "alunos:editar"), true);
  assert.equal(pode("GESTOR", "configuracoes:editar"), false);
  assert.equal(pode("PROFESSOR", "financeiro:ver"), false);
  assert.equal(pode("ATENDENTE", "alunos:ver"), true);
  assert.equal(pode("ATENDENTE", "mentorias:editar"), false);
  assert.equal(pode("ALUNO", "alunos:ver"), false);
});
