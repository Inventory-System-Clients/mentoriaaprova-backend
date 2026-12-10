import { test } from "node:test";
import assert from "node:assert/strict";
import { somarMeses, inicioDoNovoPeriodo, fimDoAcesso, situacao } from "../src/services/pagamentos/periodos.js";
import { cpfValido } from "../src/utils/cpf.js";

test("soma meses respeitando o fim do mês", () => {
  assert.equal(somarMeses("2026-12-10", 12), "2027-12-10");
  assert.equal(somarMeses("2027-01-31", 1), "2027-02-28");
  assert.equal(somarMeses("2027-11-15", 1), "2027-12-15");
});

test("novo período: emenda se renovou antes ou dentro da tolerância; senão começa hoje", () => {
  assert.equal(inicioDoNovoPeriodo(null, "2026-12-10", 2), "2026-12-10");
  assert.equal(inicioDoNovoPeriodo("2026-12-20", "2026-12-10", 2), "2026-12-20");
  assert.equal(inicioDoNovoPeriodo("2026-12-08", "2026-12-10", 2), "2026-12-08");
  assert.equal(inicioDoNovoPeriodo("2026-12-01", "2026-12-10", 2), "2026-12-10");
});

test("acesso: tolerância de 2 dias; cancelada vai só até o fim do período", () => {
  assert.equal(fimDoAcesso({ validoAte: "2027-12-10", status: "ativa" }, 2), "2027-12-12");
  assert.equal(fimDoAcesso({ validoAte: "2027-12-10", status: "cancelada" }, 2), "2027-12-10");
});

test("situação: ativa, atrasada (2 dias) e bloqueada", () => {
  const a = { validoAte: "2026-12-10", status: "ativa" };
  assert.equal(situacao(a, "2026-12-10", 2), "ativa");
  assert.equal(situacao(a, "2026-12-12", 2), "atrasada");
  assert.equal(situacao(a, "2026-12-13", 2), "inadimplente");
  assert.equal(situacao({ ...a, status: "cancelada" }, "2026-12-11", 2), "encerrada");
});

test("CPF", () => {
  assert.equal(cpfValido("529.982.247-25"), true);
  assert.equal(cpfValido("111.111.111-11"), false);
  assert.equal(cpfValido("529.982.247-24"), false);
});
