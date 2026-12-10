import { Configuracao } from "../../models/index.js";
import { cifrar, decifrar, mascarar } from "../../utils/cofre.js";
import { erroHttp } from "../../utils/http.js";

// Cliente da Evolution API (o mesmo gateway de WhatsApp do sistema antigo).
// URL, instância e chave ficam cifradas no banco, nunca no código.

const CHAVE_CONFIG = "whatsapp_credenciais";

const lerCredenciais = async () => {
  const linha = await Configuracao.findByPk(CHAVE_CONFIG);
  if (!linha?.valor?.cifrado) return {};
  try {
    return decifrar(linha.valor.cifrado);
  } catch {
    return {};
  }
};

export const salvarCredenciais = async ({ url, instancia, apiKey }, usuarioId) => {
  const atuais = await lerCredenciais();
  const novas = {
    url: (url?.trim() || atuais.url || "").replace(/\/+$/, ""),
    instancia: instancia?.trim() || atuais.instancia || "",
    apiKey: apiKey?.trim() || atuais.apiKey || "",
  };
  if (!/^https:\/\//i.test(novas.url)) throw erroHttp(422, "Informe a URL da Evolution API (começando com https://).");
  if (!novas.instancia || !novas.apiKey) throw erroHttp(422, "Informe a instância e a API key da Evolution.");
  await Configuracao.upsert({ chave: CHAVE_CONFIG, valor: { cifrado: cifrar(novas) }, atualizadoPor: usuarioId });
  return statusCredenciais();
};

export const statusCredenciais = async () => {
  const c = await lerCredenciais();
  return { configurado: Boolean(c.url && c.instancia && c.apiKey), url: c.url || "", instancia: c.instancia || "", apiKey: mascarar(c.apiKey) };
};

const chamar = async (metodo, caminho, corpo) => {
  const c = await lerCredenciais();
  if (!c.url || !c.instancia || !c.apiKey) throw erroHttp(503, "WhatsApp não configurado. Cadastre a Evolution API em WhatsApp › Conexão.");
  const resposta = await fetch(`${c.url}${caminho.replace("{instancia}", encodeURIComponent(c.instancia))}`, {
    method: metodo,
    headers: { apikey: c.apiKey, "Content-Type": "application/json" },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const texto = await resposta.text();
  let dados;
  try { dados = JSON.parse(texto); } catch { dados = { bruto: texto.slice(0, 300) }; }
  if (!resposta.ok) {
    const msg = dados?.response?.message || dados?.message || dados?.error || `HTTP ${resposta.status}`;
    throw erroHttp(502, `Evolution: ${Array.isArray(msg) ? msg.join("; ") : String(msg).slice(0, 300)}`);
  }
  return dados;
};

// "number" + "text" é o formato da v2; "textMessage" mantém a v1 funcionando.
export const enviarTexto = (numero, texto) => chamar("POST", "/message/sendText/{instancia}", { number: numero, text: texto, textMessage: { text: texto } });

export const estadoConexao = async () => {
  const d = await chamar("GET", "/instance/connectionState/{instancia}");
  const estado = d?.instance?.state || d?.state || "desconhecido";
  return { estado, conectado: estado === "open" };
};
