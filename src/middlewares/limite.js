// Limite de requisições por IP (janela fixa, em memória). Suficiente para uma
// instância; com várias instâncias, trocar por Redis.
export const limitar = ({ janelaMs = 60_000, maximo = 60, chave = "geral", mensagem = "Muitas tentativas. Aguarde um pouco e tente de novo." } = {}) => {
  const contagem = new Map();
  setInterval(() => {
    const agora = Date.now();
    for (const [k, v] of contagem) if (v.ate < agora) contagem.delete(k);
  }, janelaMs).unref();

  return (req, res, next) => {
    const k = `${chave}:${req.ip}`;
    const agora = Date.now();
    const atual = contagem.get(k);
    if (!atual || atual.ate < agora) {
      contagem.set(k, { n: 1, ate: agora + janelaMs });
      return next();
    }
    atual.n++;
    if (atual.n > maximo) {
      res.set("Retry-After", String(Math.ceil((atual.ate - agora) / 1000)));
      return res.status(429).json({ error: mensagem });
    }
    return next();
  };
};
