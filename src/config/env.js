import dotenv from "dotenv";

dotenv.config();

// Todas as variáveis de ambiente passam por aqui: o resto do código nunca lê
// process.env direto. Segredo obrigatório ausente em produção derruba o boot
// (melhor do que subir aceitando token assinado com chave vazia).
const producao = process.env.NODE_ENV === "production";

const obrigatoria = (nome, padraoDev) => {
  const valor = process.env[nome];
  if (valor) return valor;
  if (producao) throw new Error(`Variável de ambiente ${nome} não definida.`);
  return padraoDev;
};

export const env = {
  producao,
  porta: Number(process.env.PORT || 3333),
  timezone: process.env.TZ || "America/Fortaleza",

  databaseUrl: process.env.DATABASE_URL || "",
  dbSsl: process.env.DB_SSL !== "false",
  db: {
    nome: process.env.DB_NAME || "mentoriaaprova_db",
    usuario: process.env.DB_USER || "postgres",
    senha: process.env.DB_PASSWORD || "postgres",
    host: process.env.DB_HOST || "localhost",
    porta: Number(process.env.DB_PORT || 5432),
  },

  jwtSecret: obrigatoria("JWT_SECRET", "dev-inseguro-troque-em-producao"),
  jwtExpiraEm: process.env.JWT_EXPIRES_IN || "12h",
  // Chave de 32 bytes (base64) para cifrar credenciais guardadas no banco.
  cofreChave: obrigatoria("COFRE_CHAVE", "ZGV2LWNoYXZlLWRlLTMyLWJ5dGVzLXNvLXBhcmEtZGV2IQ=="),

  frontendUrls: (process.env.FRONTEND_URL || "http://localhost:5173")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean),
  publicApiUrl: process.env.PUBLIC_API_URL || "",

  // Sistema antigo (WordPress) — rota /wp-json/ma-export/v1 do snippet "MA Export".
  legado: {
    url: process.env.LEGADO_URL || "https://cursos.mentoriaaprova.com.br",
    chave: process.env.LEGADO_EXPORT_KEY || "",
    // Minutos entre sincronizações automáticas (0 desliga).
    intervaloMin: Number(process.env.LEGADO_SYNC_MINUTOS ?? 30),
  },

  sumup: {
    apiKey: process.env.SUMUP_API_KEY || "",
    merchantCode: process.env.SUMUP_MERCHANT_CODE || "",
  },

  mercadoPago: {
    accessToken: process.env.MP_ACCESS_TOKEN || "",
    webhookSecret: process.env.MP_WEBHOOK_SECRET || "",
  },

  ia: {
    anthropicKey: process.env.ANTHROPIC_API_KEY || "",
    modelo: process.env.IA_MODELO || "claude-haiku-5-5",
  },
};
