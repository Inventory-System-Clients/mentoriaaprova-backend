// Cache em memória com "stale-while-revalidate": depois que um valor existe,
// quem pede recebe na hora o último resultado; se ele passou do prazo, um
// único recálculo roda em segundo plano. Usado em indicadores agregados
// (painel, risco, gargalos), que mudam em minutos e custam centenas de ms.
const entradas = new Map();

export const memo = async (chave, ttlMs, calcular) => {
  const e = entradas.get(chave);
  const agora = Date.now();
  if (e?.valor !== undefined) {
    if (e.ate < agora && !e.recalculando) {
      e.recalculando = calcular()
        .then((valor) => entradas.set(chave, { valor, ate: Date.now() + ttlMs }))
        .catch((erro) => {
          console.error(`[cache] ${chave}:`, erro.message);
          e.recalculando = null;
        });
    }
    return e.valor;
  }
  // Primeira vez: chamadas simultâneas compartilham o mesmo cálculo.
  if (e?.primeira) return e.primeira;
  const primeira = calcular().then(
    (valor) => {
      entradas.set(chave, { valor, ate: Date.now() + ttlMs });
      return valor;
    },
    (erro) => {
      entradas.delete(chave);
      throw erro;
    },
  );
  entradas.set(chave, { primeira });
  return primeira;
};

// Esquece tudo que começa com o prefixo (ex.: depois de alterar um aluno).
export const invalidar = (prefixo = "") => {
  for (const chave of entradas.keys()) if (chave.startsWith(prefixo)) entradas.delete(chave);
};
