// Aceita o id do vídeo ou qualquer link do YouTube (watch, youtu.be, embed, live, shorts).
export const idYoutube = (valor) => {
  const v = String(valor || "").trim();
  if (!v) return null;
  if (/^[\w-]{11}$/.test(v)) return v;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
  } catch {
    return undefined;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  let id = null;
  if (host === "youtu.be") id = url.pathname.slice(1).split("/")[0];
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    id = url.searchParams.get("v") || url.pathname.match(/^\/(?:embed|live|shorts|v)\/([\w-]{11})/)?.[1] || null;
  }
  return id && /^[\w-]{11}$/.test(id) ? id : undefined;
};
