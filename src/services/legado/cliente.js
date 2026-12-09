import { env } from "../../config/env.js";

// Leitura do sistema antigo pela rota /wp-json/ma-export/v1 (snippet
// "MA Export (somente leitura)" no WPCode). Só GET; nada é gravado lá.

const TIMEOUT_MS = 60_000;
const TENTATIVAS = 3;

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

export const legadoConfigurado = () => Boolean(env.legado.url && env.legado.chave);

const get = async (caminho, params = {}) => {
  if (!legadoConfigurado()) throw new Error("Sistema antigo não configurado (LEGADO_URL / LEGADO_EXPORT_KEY).");
  const url = new URL(`${env.legado.url.replace(/\/$/, "")}/wp-json/ma-export/v1/${caminho}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);

  let ultimoErro;
  for (let tentativa = 1; tentativa <= TENTATIVAS; tentativa++) {
    try {
      const resposta = await fetch(url, {
        headers: { "X-MA-Export-Key": env.legado.chave, Accept: "application/json", "User-Agent": "MentoriaAprova-Sync/1.0" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (resposta.status === 403) throw Object.assign(new Error("O sistema antigo recusou a chave de exportação."), { definitivo: true });
      if (!resposta.ok) throw new Error(`Sistema antigo respondeu ${resposta.status} em ${caminho}.`);
      return await resposta.json();
    } catch (erro) {
      ultimoErro = erro;
      if (erro.definitivo) break;
      await esperar(1500 * tentativa);
    }
  }
  throw ultimoErro;
};

export const listarTabelas = () => get("tabelas");

// Percorre todas as páginas (por id crescente), chamando onPagina com cada lote.
const paginar = async (caminho, params, onPagina) => {
  let apos = 0;
  let total = 0;
  for (;;) {
    const pagina = await get(caminho, { ...params, after_id: apos, limit: 2000 });
    if (pagina.linhas?.length) {
      await onPagina(pagina.linhas);
      total += pagina.linhas.length;
    }
    if (pagina.fim || !pagina.linhas?.length || pagina.proximo_after_id <= apos) break;
    apos = pagina.proximo_after_id;
  }
  return total;
};

export const lerTabela = (nome, onPagina, { desde } = {}) => paginar(`tabela/${nome}`, { updated_since: desde }, onPagina);
export const lerUsuarios = (onPagina) => paginar("usuarios", {}, onPagina);
export const lerPosts = (tipo, onPagina) => paginar(`posts/${tipo}`, {}, onPagina);
export const lerMidias = (ids) => (ids.length ? get("midias", { ids: ids.slice(0, 500).join(",") }) : Promise.resolve({}));
