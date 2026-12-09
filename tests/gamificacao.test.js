import { test } from "node:test";
import assert from "node:assert/strict";
import { calcularSequencia, nivelDe } from "../src/services/gamificacaoService.js";

test("sequência conta dias seguidos até hoje", () => {
  assert.equal(calcularSequencia(["2026-12-09", "2026-12-08", "2026-12-07"], "2026-12-09"), 3);
});

test("sequência de ontem continua valendo enquanto o dia de hoje não acabou", () => {
  assert.equal(calcularSequencia(["2026-12-08", "2026-12-07"], "2026-12-09"), 2);
});

test("um dia sem estudo zera a sequência", () => {
  assert.equal(calcularSequencia(["2026-12-07", "2026-12-06"], "2026-12-09"), 0);
});

test("sequência atravessa virada de mês", () => {
  assert.equal(calcularSequencia(["2026-12-01", "2026-11-30", "2026-11-29"], "2026-12-01"), 3);
});

test("níveis crescem 20% a cada nível", () => {
  assert.deepEqual(nivelDe(0), { nivel: 1, xpNoNivel: 0, xpProximoNivel: 300 });
  assert.deepEqual(nivelDe(300), { nivel: 2, xpNoNivel: 0, xpProximoNivel: 360 });
  assert.equal(nivelDe(1110).nivel, 4);
});
