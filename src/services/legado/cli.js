import { sequelize } from "../../database/connection.js";
import { migrar } from "../../database/migrate.js";
import { sincronizar } from "./importador.js";

// npm run import:legado            → incremental (desde a última sincronização)
// npm run import:legado -- --completo → relê tudo
const completo = process.argv.includes("--completo");

const inicio = Date.now();
migrar()
  .then(() => sincronizar({ completo, origem: "cli" }))
  .then((registro) => {
    console.log(JSON.stringify(registro.resumo, null, 2));
    console.log(`[legado] concluído em ${Math.round((Date.now() - inicio) / 1000)} s`);
  })
  .catch((erro) => {
    console.error("[legado] falhou:", erro);
    process.exitCode = 1;
  })
  .finally(() => sequelize.close());
