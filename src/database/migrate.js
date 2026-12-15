import { fileURLToPath } from "url";
import bcrypt from "bcryptjs";
import { sequelize } from "./connection.js";
import { Usuario } from "../models/index.js";

// Registros criados na plataforma nova começam neste id. Os ids abaixo dele
// são do sistema antigo (preservados na importação), então um cadastro novo
// lá durante a transição nunca colide com um cadastro novo aqui.
export const INICIO_IDS_NOVOS = 10_000_000;
// Aulas antigas têm id = id do post × 1000 + posição (passa de 10 milhões), então
// as criadas no painel começam numa faixa própria, longe das que vêm do antigo.
export const INICIO_IDS_AULAS_NOVAS = 1_000_000_000;
const inicioDe = (tabela) => (tabela === "aulas" ? INICIO_IDS_AULAS_NOVAS : INICIO_IDS_NOVOS);

const TABELAS_COM_ID_LEGADO = [
  "usuarios", "carreiras", "mentorias", "disciplinas", "conteudos", "disciplina_conteudos", "metas",
  "meta_disciplinas", "meta_disciplina_conteudos", "ciclos", "ciclo_conteudos", "matriculas", "progresso_ciclos",
  "recursos", "aulas", "bancas", "orgaos", "questoes", "avaliacoes",
];

export const ajustarSequencias = async () => {
  for (const tabela of TABELAS_COM_ID_LEGADO) {
    await sequelize.query(
      `SELECT setval(pg_get_serial_sequence('${tabela}', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${tabela} WHERE id >= ${inicioDe(tabela)}), ${inicioDe(tabela)}), (SELECT COUNT(*) > 0 FROM ${tabela} WHERE id >= ${inicioDe(tabela)}))`,
    );
  }
};

// alter: cria tabelas e colunas novas sem apagar dados.
export const migrar = async () => {
  await sequelize.authenticate();
  await sequelize.sync({ alter: true });
  await ajustarSequencias();

  // Administrador inicial só quando não existe nenhum (credenciais do .env).
  const email = process.env.ADMIN_EMAIL;
  const senha = process.env.ADMIN_PASSWORD;
  if (email && senha && !(await Usuario.count({ where: { papel: "ADMIN" } }))) {
    await Usuario.create({ nome: "Administrador", email, senhaHash: await bcrypt.hash(senha, 12), papel: "ADMIN" });
    console.log(`[migrate] administrador inicial criado: ${email}`);
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  migrar()
    .then(() => {
      console.log("[migrate] banco atualizado.");
      return sequelize.close();
    })
    .catch((erro) => {
      console.error("[migrate] falhou:", erro);
      process.exit(1);
    });
}
