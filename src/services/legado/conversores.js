// Conversão dos valores do MySQL antigo (tudo chega como texto).

export const int = (v) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
};
export const intOuZero = (v) => int(v) ?? 0;
export const num = (v) => {
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};
export const bool = (v) => v === true || v === 1 || v === "1" || v === "true";
export const texto = (v) => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
};

// O WordPress grava datas no horário local do site (America/Fortaleza, -03:00, sem horário de verão).
export const data = (v) => {
  const s = texto(v);
  if (!s || s.startsWith("0000-00-00")) return null;
  const iso = s.length === 10 ? `${s}T00:00:00-03:00` : `${s.replace(" ", "T")}-03:00`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
};
export const dataSimples = (v) => {
  const s = texto(v);
  return !s || s.startsWith("0000-00-00") ? null : s.slice(0, 10);
};

export const json = (v, padrao) => {
  if (v && typeof v === "object") return v;
  try {
    return v ? JSON.parse(v) : padrao;
  } catch {
    return padrao;
  }
};

export const digitos = (v) => String(v ?? "").replace(/\D/g, "") || null;

export const prestoId = (shortcode) => int(String(shortcode || "").match(/presto_player\s+id\s*=\s*["']?(\d+)/i)?.[1]);
