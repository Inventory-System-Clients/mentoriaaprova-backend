import { Router } from "express";
import { rota } from "../utils/http.js";
import { limitar } from "../middlewares/limite.js";
import * as financeiro from "../services/financeiroService.js";
import { cadastrarEAssinar } from "../services/cadastroService.js";

// Rotas sem login: vitrine de planos e compra pelo site.
const router = Router();

router.get("/planos", rota(async (_req, res) => res.json(await financeiro.planos.listar(true, { comMentorias: true }))));
router.post("/planos/simular", limitar({ chave: "simular", janelaMs: 60_000, maximo: 20 }), rota(async (req, res) => {
  const r = await financeiro.simular(Number(req.body?.planoId) || 0, req.body?.cupom, req.body?.forma);
  res.json({ valorCentavos: r.valorCentavos, valorOriginalCentavos: r.valorOriginalCentavos, cupom: r.cupom, opcao: r.opcao });
}));
router.post("/assinar", limitar({ chave: "cadastro", janelaMs: 30 * 60_000, maximo: 6 }), rota(async (req, res) => res.status(201).json(await cadastrarEAssinar(req.body || {}))));

export default router;
