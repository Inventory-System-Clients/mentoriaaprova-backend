import { erroHttp } from "../../utils/http.js";

// Guarda-roupa do Aprovinho: cada item é liberado num nível de XP e veste uma
// parte dele (um item por parte). O desenho de cada item fica no front-end
// (components/mascote/Aprovinho.jsx), pelo mesmo id.

export const PARTES = ["cabeca", "rosto", "pescoco", "costas"];
export const NOME_PARTE = { cabeca: "Cabeça", rosto: "Rosto", pescoco: "Pescoço", costas: "Costas" };

export const ITENS = [
  { id: "capelo", parte: "cabeca", nome: "Capelo de formatura", nivel: 1 },
  { id: "oculos", parte: "rosto", nome: "Óculos de leitura", nivel: 2 },
  { id: "gravata", parte: "pescoco", nome: "Gravata-borboleta", nivel: 3 },
  { id: "bone", parte: "cabeca", nome: "Boné", nivel: 4 },
  { id: "cachecol", parte: "pescoco", nome: "Cachecol", nivel: 5 },
  { id: "oculos_escuros", parte: "rosto", nome: "Óculos escuros", nivel: 6 },
  { id: "gorro", parte: "cabeca", nome: "Gorro de lã", nivel: 8 },
  { id: "capa", parte: "costas", nome: "Capa de herói", nivel: 10 },
  { id: "coroa", parte: "cabeca", nome: "Coroa de aprovado", nivel: 15 },
];

const PADRAO = { cabeca: "capelo", rosto: null, pescoco: null, costas: null };
const item = (id) => ITENS.find((i) => i.id === id);

// O que o Aprovinho veste agora: o escolhido, se ainda estiver liberado.
export const visualAtual = (preferencias, nivel) => {
  const salvo = preferencias?.mascoteVisual || {};
  return Object.fromEntries(PARTES.map((parte) => {
    const escolhido = Object.hasOwn(salvo, parte) ? salvo[parte] : PADRAO[parte];
    const i = escolhido && item(escolhido);
    if (i && i.parte === parte && i.nivel <= nivel) return [parte, i.id];
    // Sem escolha válida: volta ao padrão (o capelo é de todos).
    return [parte, escolhido === null ? null : PADRAO[parte]];
  }));
};

export const guardaRoupa = (nivel) => ITENS.map((i) => ({ ...i, liberado: i.nivel <= nivel }));

// Valida a troca de roupa pedida pelo aluno (só itens do nível dele).
export const validarVisual = (dados, nivel) => {
  if (!dados || typeof dados !== "object") throw erroHttp(422, "Escolha inválida.");
  const novo = {};
  for (const parte of PARTES) {
    if (!Object.hasOwn(dados, parte)) continue;
    const v = dados[parte];
    if (v === null || v === "") { novo[parte] = null; continue; }
    const i = item(String(v));
    if (!i || i.parte !== parte) throw erroHttp(422, "Item inválido para essa parte.");
    if (i.nivel > nivel) throw erroHttp(403, `${i.nome} libera no nível ${i.nivel}. Continue estudando!`);
    novo[parte] = i.id;
  }
  return novo;
};
