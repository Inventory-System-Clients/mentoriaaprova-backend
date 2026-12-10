import { test } from "node:test";
import assert from "node:assert/strict";
import { calcularHumor } from "../src/services/mascote/humor.js";

const base = { nome: "Ana", sequencia: 0, aulas7: 0, provas7: 0, media7: null, visitas7: 1, estudouHoje: false, metaAtingida: false, diasSemEstudo: 0 };

test("aluno dedicado deixa o mascote radiante", () => {
  const r = calcularHumor({ ...base, sequencia: 8, aulas7: 9, provas7: 6, media7: 88, visitas7: 7, estudouHoje: true, metaAtingida: true });
  assert.equal(r.humor, "radiante");
  assert.ok(r.energia >= 90);
});

test("sumido há dias: saudade e pouca energia", () => {
  const r = calcularHumor({ ...base, diasSemEstudo: 6, visitas7: 0 });
  assert.equal(r.humor, "saudade");
  assert.ok(r.energia < 20);
  assert.match(r.falas[0], /6 dias/);
});

test("notas baixas seguram a alegria", () => {
  const r = calcularHumor({ ...base, sequencia: 5, aulas7: 6, provas7: 4, media7: 45, visitas7: 6, estudouHoje: true });
  assert.equal(r.humor, "preocupado");
  assert.ok(r.motivos.some((m) => m.tom === "ruim"));
});

test("quem estudou hoje nunca fica triste", () => {
  const r = calcularHumor({ ...base, diasSemEstudo: 0, estudouHoje: true, visitas7: 1 });
  assert.notEqual(r.humor, "triste");
  assert.notEqual(r.humor, "saudade");
});

test("aluno novo é recebido com boas-vindas", () => {
  const r = calcularHumor({ ...base, diasSemEstudo: null });
  assert.equal(r.humor, "tranquilo");
  assert.match(r.falas[0], /Aprovinho/);
});
