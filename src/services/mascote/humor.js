// Humor do mascote (Aprovinho) a partir do comportamento do aluno.
// Função pura, sem banco: recebe os sinais já calculados e devolve humor,
// energia (0–100), falas e os motivos, para o aluno entender o porquê.
//
// Humores, do melhor para o pior: radiante, feliz, tranquilo, preocupado,
// triste e saudade (sumiu há dias).

const limitar = (v, min, max) => Math.max(min, Math.min(max, v));

export const calcularEnergia = (s) => {
  let e = 45;
  e += Math.min(s.sequencia || 0, 10) * 3;
  e += Math.min(s.aulas7 || 0, 10) * 2;
  e += Math.min(s.provas7 || 0, 8) * 2;
  e += Math.min(s.visitas7 || 0, 7) * 1.5;
  if (s.provas7 && s.media7 !== null && s.media7 !== undefined) e += (s.media7 - 65) * 0.4;
  if (s.estudouHoje) e += 8;
  if (s.metaAtingida) e += 7;
  const parado = s.diasSemEstudo ?? 30;
  if (parado >= 2) e -= Math.min((parado - 1) * 9, 70);
  return Math.round(limitar(e, 3, 100));
};

export const calcularHumor = (s, { diasSaudade = 3 } = {}) => {
  const energia = calcularEnergia(s);
  const parado = s.diasSemEstudo;
  const notasRuins = (s.provas7 || 0) >= 2 && s.media7 !== null && s.media7 < 60;
  let humor;
  if (parado === null || parado === undefined) humor = "tranquilo";
  else if (parado >= diasSaudade) humor = "saudade";
  else if (energia >= 82) humor = "radiante";
  else if (energia >= 62) humor = "feliz";
  else if (energia >= 42) humor = "tranquilo";
  else if (energia >= 22) humor = "preocupado";
  else humor = "triste";
  // Notas baixas seguram a alegria, mas quem estudou hoje nunca fica triste.
  if (notasRuins && ["radiante", "feliz"].includes(humor)) humor = "preocupado";
  if (s.estudouHoje && ["triste", "saudade"].includes(humor)) humor = "preocupado";
  if (s.metaAtingida && humor !== "radiante") humor = notasRuins ? "tranquilo" : "feliz";
  if (parado === null && !s.provas7 && !s.aulas7) humor = "tranquilo";
  return { humor, energia, falas: falasPara(humor, s, notasRuins, parado), motivos: motivos(s, notasRuins, parado) };
};

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

const falasPara = (humor, s, notasRuins, parado) => {
  const n = s.nome ? `, ${s.nome}` : "";
  const N = s.nome || "Ei";
  const seq = s.sequencia || 0;
  if (parado === null || parado === undefined) {
    return [
      `Oi${n}! Eu sou o Aprovinho, seu parceiro de estudos. Vamos começar a primeira etapa juntos?`,
      "Cada aula e cada prova me dão energia. Bora fazer a primeira hoje?",
    ];
  }
  switch (humor) {
    case "radiante":
      return [
        `${N}, que fase! ${seq > 1 ? `${seq} dias seguidos de estudo` : "Você está voando"} — estou cheio de energia!`,
        `Você está entre os mais dedicados. ${s.aulas7 ? `${plural(s.aulas7, "aula", "aulas")} nesta semana!` : ""} Continua assim que a aprovação vem.`,
        "Sério, estou orgulhoso. Mais uma etapa hoje para manter o ritmo?",
      ];
    case "feliz":
      return [
        `Bom te ver por aqui${n}! ${seq > 1 ? `Já são ${seq} dias seguidos.` : "Seu ritmo está ótimo."}`,
        s.metaAtingida ? "Meta do dia batida! Fiquei feliz demais." : "Falta pouco para a meta do dia. Vamos fechar?",
        "Cada etapa aprovada me deixa mais forte. Bora para a próxima?",
      ];
    case "tranquilo":
      return [
        notasRuins ? `Você está vindo, isso é ótimo${n}. Agora vamos caprichar nas revisões para subir essas notas.` : `Oi${n}! Que tal uma aula hoje para eu ganhar um pouco de energia?`,
        "Um pouquinho todo dia faz mais diferença do que muito de vez em quando.",
        s.estudouHoje ? "Já estudou hoje, boa! Mais uma etapa e a meta do dia sai." : "Ainda não estudamos hoje. Bora começar por uma etapa curta?",
      ];
    case "preocupado":
      return notasRuins
        ? [
          `${N}, suas últimas provas ficaram abaixo do esperado (média ${s.media7}%). Fiquei preocupado…`,
          "Que tal rever a videoaula antes de tentar de novo? Eu acredito em você.",
          "Errar faz parte. Lê os comentários das questões erradas e tenta outra vez.",
        ]
        : [
          `Estou sentindo falta das nossas aulas${n}… minha energia está baixando.`,
          `Faz ${plural(parado, "dia", "dias")} que você não estuda. Bora retomar com uma etapa só?`,
          "Só 20 minutinhos hoje já me animam. Vamos?",
        ];
    case "triste":
      return [
        `${N}, estou ficando fraquinho… quase não estudamos nesta semana.`,
        "Fiquei um pouco desapontado, mas sei que você consegue virar esse jogo.",
        "Uma aula hoje e eu volto a sorrir. Promete?",
      ];
    case "saudade":
    default:
      return [
        `${N}, faz ${plural(parado, "dia", "dias")} que você não aparece na mentoria… estou com saudade.`,
        "Sem estudo minha energia acabou. Volta pra mim? Começa com uma aula só.",
        "A prova não espera. Vamos retomar hoje, nem que seja um pouquinho?",
      ];
  }
};

const motivos = (s, notasRuins, parado) => {
  const m = [];
  if (s.sequencia >= 2) m.push({ tom: "bom", texto: `${s.sequencia} dias seguidos de estudo` });
  if (s.metaAtingida) m.push({ tom: "bom", texto: "Meta do dia batida" });
  if (s.aulas7) m.push({ tom: "bom", texto: `${plural(s.aulas7, "aula concluída", "aulas concluídas")} em 7 dias` });
  if (s.provas7 && !notasRuins) m.push({ tom: "bom", texto: `${plural(s.provas7, "prova", "provas")} em 7 dias, média ${s.media7}%` });
  if (notasRuins) m.push({ tom: "ruim", texto: `Média de ${s.media7}% nas provas da semana` });
  if (parado >= 2) m.push({ tom: "ruim", texto: `${plural(parado, "dia", "dias")} sem estudar` });
  if (!s.aulas7 && !s.provas7 && parado !== null) m.push({ tom: "ruim", texto: "Nenhuma aula ou prova nesta semana" });
  if ((s.visitas7 || 0) >= 4) m.push({ tom: "bom", texto: `Entrou em ${s.visitas7} dos últimos 7 dias` });
  return m;
};
