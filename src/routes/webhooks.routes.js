import { Router } from "express";
import { processarWebhook } from "../services/financeiroService.js";
import { processarCheckoutSumup } from "../services/pagamentos/cobrancaSumup.js";
import { limitar } from "../middlewares/limite.js";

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

// SumUp: o corpo traz só { event_type, id }, sem assinatura. Nada é liberado
// pelo corpo: o checkout é consultado na API da SumUp. Erro → 500 e a SumUp
// reenvia (1 min, 5 min, 20 min, 2 h).
router.post("/sumup", limitar({ chave: "webhook-sumup", janelaMs: 60_000, maximo: 120 }), async (req, res) => {
  const id = req.body?.id;
  if (req.body?.event_type !== "CHECKOUT_STATUS_CHANGED" || !id || !/^[\w-]{6,80}$/.test(String(id))) return res.json({ ok: true, ignorado: true });
  try {
    res.json({ ok: true, ...(await processarCheckoutSumup(String(id))) });
  } catch (erro) {
    console.error("[webhook sumup]", erro.message);
    res.status(500).json({ error: "Falha ao processar; tente novamente." });
  }
});

export default router;
