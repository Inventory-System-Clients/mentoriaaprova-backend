import { Router } from "express";
import { rota } from "../utils/http.js";
import { limitar } from "../middlewares/limite.js";
import * as financeiro from "../services/financeiroService.js";
import { cadastrarEAssinar } from "../services/cadastroService.js";
import * as pagar from "../services/pagamentos/cobrancaSumup.js";

// Rotas sem login: vitrine de planos e compra pelo site.
const router = Router();

router.get("/planos", rota(async (_req, res) => res.json(await financeiro.planos.listar(true, { comMentorias: true }))));
router.post("/planos/simular", limitar({ chave: "simular", janelaMs: 60_000, maximo: 20 }), rota(async (req, res) => {
  const r = await financeiro.simular(Number(req.body?.planoId) || 0, req.body?.cupom, req.body?.forma);
  res.json({ valorCentavos: r.valorCentavos, valorOriginalCentavos: r.valorOriginalCentavos, cupom: r.cupom, opcao: r.opcao });
}));
router.post("/assinar", limitar({ chave: "cadastro", janelaMs: 30 * 60_000, maximo: 6 }), rota(async (req, res) => res.status(201).json(await cadastrarEAssinar(req.body || {}))));

// Página /pagar/:codigo (SumUp). O código é aleatório e longo; quem tem o
// link pode pagar, mas só vê o primeiro nome do aluno e o valor.
const lim = limitar({ chave: "pagar", janelaMs: 10 * 60_000, maximo: 30 });
router.get("/cobrancas/:codigo", limitar({ chave: "ver-cobranca", janelaMs: 60_000, maximo: 40 }), rota(async (req, res) => res.json(await pagar.dadosDaCobranca(req.params.codigo))));
router.post("/cobrancas/:codigo/pix", lim, rota(async (req, res) => res.json(await pagar.gerarPix(req.params.codigo, req.body || {}))));
router.post("/cobrancas/:codigo/boleto", lim, rota(async (req, res) => res.json(await pagar.gerarBoleto(req.params.codigo, req.body || {}))));
router.post("/cobrancas/:codigo/cartao", lim, rota(async (req, res) => res.json(await pagar.pagarComCartao(req.params.codigo))));
router.post("/cobrancas/:codigo/cartao-salvo", lim, rota(async (req, res) => res.json(await pagar.iniciarCartaoSalvo(req.params.codigo))));
router.post("/cobrancas/:codigo/cartao-salvo/concluir", lim, rota(async (req, res) => res.json(await pagar.concluirCartaoSalvo(req.params.codigo, String(req.body?.checkoutId || "")))));

export default router;
