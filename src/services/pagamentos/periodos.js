// Regras de datas da cobrança. Funções puras (datas "AAAA-MM-DD").

export const somarDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Soma meses mantendo o dia; se o mês não tem esse dia (31/01 + 1 mês),
// usa o último dia do mês.
export const somarMeses = (iso, meses) => {
  const [a, m, d] = iso.split("-").map(Number);
  const alvo = new Date(Date.UTC(a, m - 1 + meses, 1, 12));
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0, 12)).getUTCDate();
  alvo.setUTCDate(Math.min(d, ultimo));
  return alvo.toISOString().slice(0, 10);
};

export const diasEntre = (de, ate) => Math.round((new Date(`${ate}T12:00:00Z`) - new Date(`${de}T12:00:00Z`)) / 86_400_000);

// De onde conta o novo período quando um pagamento é confirmado:
// - renovou antes de vencer, ou pagou dentro da tolerância: emenda no fim do
//   período atual (o ciclo não "anda");
// - já estava bloqueado (passou da tolerância) ou é a primeira compra: hoje.
export const inicioDoNovoPeriodo = (validoAte, hoje, tolerancia) => {
  if (!validoAte) return hoje;
  if (validoAte >= hoje) return validoAte;
  return diasEntre(validoAte, hoje) <= tolerancia ? validoAte : hoje;
};

// Último dia em que a matrícula fica aberta.
export const fimDoAcesso = ({ validoAte, status }, tolerancia) => {
  if (!validoAte) return null;
  if (status === "cancelada" || status === "encerrada") return validoAte;
  return somarDias(validoAte, tolerancia);
};

// Situação de uma assinatura paga, conforme a data de hoje.
export const situacao = ({ validoAte, status }, hoje, tolerancia) => {
  if (!validoAte || ["pendente", "pausada"].includes(status)) return status;
  if (status === "cancelada") return hoje > validoAte ? "encerrada" : "cancelada";
  if (status === "encerrada") return status;
  if (hoje <= validoAte) return "ativa";
  return diasEntre(validoAte, hoje) <= tolerancia ? "atrasada" : "inadimplente";
};
