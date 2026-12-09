// Erros com status HTTP e mensagem pronta para o usuário final.
export class ErroHttp extends Error {
  constructor(status, mensagem, detalhes) {
    super(mensagem);
    this.status = status;
    this.detalhes = detalhes;
  }
}

export const erroHttp = (status, mensagem, detalhes) => new ErroHttp(status, mensagem, detalhes);

// Envolve handlers async: qualquer exceção vai para o middleware de erro.
export const rota = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export const paginacao = (query, { padrao = 20, maximo = 100 } = {}) => {
  const pagina = Math.max(1, Number.parseInt(query.pagina, 10) || 1);
  const porPagina = Math.min(maximo, Math.max(1, Number.parseInt(query.porPagina, 10) || padrao));
  return { pagina, porPagina, offset: (pagina - 1) * porPagina, limit: porPagina };
};

export const respostaPaginada = ({ rows, count }, { pagina, porPagina }) => ({
  itens: rows,
  total: count,
  pagina,
  porPagina,
  paginas: Math.max(1, Math.ceil(count / porPagina)),
});

export const somenteDigitos = (v) => String(v ?? "").replace(/\D/g, "");
