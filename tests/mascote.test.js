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

import { planejarMensagem, normalizarTelefone } from "../src/services/whatsapp/mensagens.js";
import { pontuar } from "../src/services/rankingMentoriaService.js";

const cfg = { hoje: "2026-12-10", diasSaudade: 3, link: "https://exemplo/aluno" };
const aluno = { usuarioId: 7, nome: "Ana", diasSemEstudo: 0, ultimaDia: "2026-12-10", diasDeConta: 90, provas7: 0, media7: null, sequencia: 0 };

test("telefone vira formato internacional; inválido é recusado", () => {
  assert.equal(normalizarTelefone("(85) 99999-1234"), "5585999991234");
  assert.equal(normalizarTelefone("5585999991234"), "5585999991234");
  assert.equal(normalizarTelefone("1234"), null);
});

test("saudade sai por marco e a referência só muda no marco seguinte", () => {
  const a = planejarMensagem({ ...aluno, diasSemEstudo: 4, ultimaDia: "2026-12-06" }, cfg);
  const b = planejarMensagem({ ...aluno, diasSemEstudo: 6, ultimaDia: "2026-12-06" }, cfg);
  const c = planejarMensagem({ ...aluno, diasSemEstudo: 8, ultimaDia: "2026-12-06" }, cfg);
  assert.equal(a.tipo, "saudade");
  assert.equal(a.referencia, b.referencia);
  assert.notEqual(a.referencia, c.referencia);
  assert.match(a.texto, /Ana/);
});

test("quem está estudando bem não recebe nada; sequência de 7 dias ganha parabéns", () => {
  assert.equal(planejarMensagem({ ...aluno, sequencia: 3 }, cfg), null);
  assert.equal(planejarMensagem({ ...aluno, sequencia: 7 }, cfg).tipo, "parabens");
});

test("notas baixas na semana geram um alerta gentil", () => {
  const m = planejarMensagem({ ...aluno, provas7: 3, media7: 45 }, cfg);
  assert.equal(m.tipo, "notas_baixas");
  assert.match(m.texto, /45%/);
});

test("ranking: dúvidas e resumos têm teto", () => {
  const p = { pontosPorMinutoAula: 1, pontosPorDiaAtivo: 10, pontosPorProva: 5, pontosPorAprovacao: 20, pontosPorAcerto: 1, pontosPorDuvida: 15, pontosPorResumo: 10, limiteDuvidas: 2, limiteResumos: 3 };
  const r = pontuar({ minutos: 30, diasAtivos: 2, provas: 1, aprovacoes: 1, acertos: 8, duvidas: 50, resumos: 50 }, p);
  assert.deepEqual(r.partes, { aulas: 30, participacao: 20, provas: 33, duvidas: 30, resumos: 30 });
  assert.equal(r.pontos, 143);
});
