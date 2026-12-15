import { Usuario } from "../models/index.js";
import { assinarToken } from "../middlewares/auth.js";
import { hashSenha, dadosPublicos } from "./authService.js";
import { assinar, simular } from "./financeiroService.js";
import { erroHttp, somenteDigitos } from "../utils/http.js";
import { cpfValido } from "../utils/cpf.js";

// Compra pelo site: cria a conta do aluno e já abre o pagamento.
// A matrícula só é liberada quando o Mercado Pago confirmar.
export const cadastrarEAssinar = async (dados) => {
  // Campo escondido no formulário: robôs preenchem, pessoas não.
  if (dados.site) throw erroHttp(422, "Não foi possível concluir o cadastro.");
  const nome = String(dados.nome || "").trim().replace(/\s+/g, " ");
  const email = String(dados.email || "").trim().toLowerCase();
  const telefone = somenteDigitos(dados.telefone);
  const cpf = somenteDigitos(dados.cpf);
  if (nome.length < 5 || !nome.includes(" ")) throw erroHttp(422, "Informe seu nome completo.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw erroHttp(422, "E-mail inválido.");
  if (telefone.length < 10 || telefone.length > 13) throw erroHttp(422, "Informe seu WhatsApp com DDD.");
  if (!cpfValido(cpf)) throw erroHttp(422, "CPF inválido.");
  if (!dados.aceite) throw erroHttp(422, "É preciso aceitar os termos e a política de privacidade.");
  if (await Usuario.findOne({ where: { email }, attributes: ["id"] })) {
    throw erroHttp(409, "Já existe uma conta com este e-mail. Entre com sua senha para assinar.");
  }
  // Confere plano, forma e cupom antes de criar a conta.
  await simular(Number(dados.planoId), dados.cupom, dados.forma);
  const senhaHash = await hashSenha(dados.senha);
  const usuario = await Usuario.create({ nome: nome.slice(0, 255), email, telefone, cpf, senhaHash, papel: "ALUNO", origem: "site", consentimentoLgpdEm: new Date() });
  let checkoutUrl;
  try {
    ({ checkoutUrl } = await assinar(usuario, { planoId: Number(dados.planoId), forma: dados.forma, cupom: dados.cupom }));
  } catch (erro) {
    // Falhou ao abrir o pagamento: desfaz a conta para a pessoa poder tentar de novo.
    await usuario.destroy();
    throw erro;
  }
  return { token: assinarToken(usuario), usuario: dadosPublicos(usuario), checkoutUrl };
};
