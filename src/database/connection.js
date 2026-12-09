import { Sequelize } from "sequelize";
import { env } from "../config/env.js";

const comuns = {
  dialect: "postgres",
  timezone: "-03:00",
  logging: process.env.DB_LOGGING === "true" ? console.log : false,
  pool: { max: 10, min: 0, acquire: 30000, idle: 10000 },
  define: { underscored: true, freezeTableName: false },
};

// DATABASE_URL (Render) tem prioridade; senão, variáveis do desenvolvimento local.
export const sequelize = env.databaseUrl
  ? new Sequelize(env.databaseUrl, {
      ...comuns,
      dialectOptions: env.dbSsl ? { ssl: { require: true, rejectUnauthorized: false } } : {},
    })
  : new Sequelize(env.db.nome, env.db.usuario, env.db.senha, {
      ...comuns,
      host: env.db.host,
      port: env.db.porta,
    });
