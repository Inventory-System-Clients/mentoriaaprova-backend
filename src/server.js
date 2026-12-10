import { env } from "./config/env.js";
import { cofreValido } from "./utils/cofre.js";
import { criarApp } from "./app.js";
import { migrar } from "./database/migrate.js";
import { sincronizar } from "./services/legado/importador.js";
import { legadoConfigurado } from "./services/legado/cliente.js";
import { dashboard, alunosEmRisco } from "./services/adminService.js";
import { iniciarAgendamento as iniciarWhatsapp } from "./services/whatsapp/fila.js";
import { iniciarRotinaCobranca } from "./services/financeiroService.js";

process.env.TZ = env.timezone;

const iniciarSincronizacaoLegado = () => {
  if (!legadoConfigurado() || !env.legado.intervaloMin) {
    console.log("[legado] sincronização automática desligada.");
    return;
  }
  const rodar = () =>
    sincronizar({ origem: "agendada" })
      .then((r) => console.log(`[legado] sincronização ${r.resumo?.modo} concluída.`))
      .catch((e) => console.error("[legado] falhou:", e.message));
  setTimeout(rodar, 60_000).unref();
  setInterval(rodar, env.legado.intervaloMin * 60_000).unref();
  console.log(`[legado] sincronizando a cada ${env.legado.intervaloMin} min.`);
};

const iniciar = async () => {
  if (!cofreValido()) console.error("[cofre] COFRE_CHAVE inválida (precisa ter 32 bytes em base64): não será possível salvar credenciais de pagamento e WhatsApp.");
  await migrar();
  const app = criarApp();
  app.listen(env.porta, () => console.log(`[api] Mentoria Aprova ouvindo na porta ${env.porta}`));
  iniciarSincronizacaoLegado();
  iniciarWhatsapp();
  iniciarRotinaCobranca();
  // Aquece os indicadores: o primeiro acesso ao painel já sai do cache.
  Promise.all([dashboard(), alunosEmRisco()]).catch((e) => console.error("[cache] aquecimento:", e.message));
};

iniciar().catch((erro) => {
  console.error("[api] falha ao iniciar:", erro);
  process.exit(1);
});
