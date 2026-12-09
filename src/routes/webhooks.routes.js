import { Router } from "express";
import { processarWebhook } from "../services/financeiroService.js";

const router = Router();

// Mercado Pago: responde 200 rápido para eventos aceitos (inclusive ignorados);
// 401 quando a assinatura não confere; 500 faz o Mercado Pago reenviar depois.
router.post("/mercadopago", async (req, res) => {
  try {
    const resultado = await processarWebhook({ query: req.query, corpo: req.body, cabecalhos: req.headers });
    res.json({ ok: true, ...resultado });
  } catch (erro) {
    if (erro.status === 401) return res.status(401).json({ error: erro.message });
    console.error("[webhook mercadopago]", erro.message);
    return res.status(500).json({ error: "Falha ao processar; tente novamente." });
  }
});

export default router;
