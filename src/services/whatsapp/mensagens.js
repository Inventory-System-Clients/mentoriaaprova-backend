// Mensagens de WhatsApp do Aprovinho. Funções puras (sem banco): decidem
// qual mensagem cabe a cada aluno hoje e escrevem o texto.
//
// Para não virar spam, cada tipo usa uma "referência" que só se repete
// quando a situação muda: a saudade de 7 dias de um mesmo período sem
// estudo sai uma vez só; notas baixas, uma vez por semana; parabéns, uma
// vez por marco de sequência.

export const MARCOS_SAUDADE = [7, 14, 30];
export const MARCOS_SEQUENCIA = [7, 15, 30, 60, 100];

const sorteio = (lista, semente) => lista[Math.abs(semente) % lista.length];

// "DAYANE" / "dayane" → "Dayane" (nomes vêm do cadastro antigo sem padrão).
export const capitalizar = (palavra) => {
  const p = String(palavra || "").trim().toLocaleLowerCase("pt-BR");
  return p ? p[0].toLocaleUpperCase("pt-BR") + p.slice(1) : "";
};
export const primeiroNome = (nome) => capitalizar(String(nome || "").trim().split(/\s+/)[0]);

// Telefone brasileiro em formato internacional (55 + DDD + número).
export const normalizarTelefone = (bruto) => {
  let d = String(bruto || "").replace(/\D/g, "");
  if (d.startsWith("0")) d = d.replace(/^0+/, "");
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  if (!/^55\d{10,11}$/.test(d)) return null;
  return d;
};

const semanaISO = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`);
  const dia = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dia);
  return d.toISOString().slice(0, 10);
};

const menosDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

const rodape = (link) => `\n\n${link ? `Acesse: ${link}\n` : ""}_Não quer mais receber? Desative em Perfil › Notificações._`;

// s: { usuarioId, nome, diasSemEstudo (null = nunca estudou), ultimaDia, diasDeConta,
//      provas7, media7, sequencia }
export const planejarMensagem = (s, { hoje, diasSaudade = 3, enviarSaudade = true, enviarNotasBaixas = true, enviarParabens = true, link = "" }) => {
  const nome = s.nome || "tudo bem";
  const semente = s.usuarioId + Number(hoje.replace(/-/g, ""));

  if (enviarSaudade && s.diasSemEstudo === null && s.diasDeConta >= 2 && s.diasDeConta <= 30) {
    return {
      tipo: "boas_vindas",
      referencia: `boas_vindas:${s.usuarioId}`,
      texto: `Oi, ${nome}! Aqui é o Aprovinho, seu parceiro de estudos na Mentoria Aprova. Vi que você ainda não começou a sua trilha… bora dar o primeiro passo hoje? Uma etapa já me deixa feliz demais.${rodape(link)}`,
    };
  }

  if (enviarSaudade && s.diasSemEstudo !== null) {
    const marcos = [...new Set([diasSaudade, ...MARCOS_SAUDADE])].sort((a, b) => a - b);
    const marco = marcos.filter((m) => s.diasSemEstudo >= m).pop();
    if (marco && s.diasSemEstudo <= 45) {
      const textos = marco >= 14
        ? [
          `${nome}, faz ${s.diasSemEstudo} dias que você não aparece na mentoria… estou com muita saudade e minha energia acabou. Sei que a rotina aperta, mas a prova não espera. Volta hoje, nem que seja para uma aula só?`,
          `${nome}, aqui é o Aprovinho. Já são ${s.diasSemEstudo} dias sem estudo e eu fiquei fraquinho de verdade. Que tal recomeçar com 20 minutinhos hoje? Eu te ajudo a retomar.`,
        ]
        : [
          `${nome}, sentimos sua falta! Faz ${s.diasSemEstudo} dias que você não estuda e eu fiquei meio triste por aqui. Bora retomar com uma etapa hoje?`,
          `Oi, ${nome}! O Aprovinho aqui, um pouco desapontado: ${s.diasSemEstudo} dias sem estudar. Você está tão perto da próxima meta… vamos voltar hoje?`,
        ];
      return { tipo: "saudade", referencia: `saudade:${s.usuarioId}:${s.ultimaDia}:${marco}`, texto: sorteio(textos, semente) + rodape(link) };
    }
  }

  if (enviarNotasBaixas && s.provas7 >= 2 && s.media7 !== null && s.media7 < 60 && s.diasSemEstudo !== null && s.diasSemEstudo <= 3) {
    const textos = [
      `${nome}, vi que suas últimas provas ficaram com média de ${s.media7}%. Fiquei preocupado, mas tenho certeza de que dá para virar! Dica do Aprovinho: reveja a videoaula e leia os comentários das questões erradas antes de tentar de novo.`,
      `Oi, ${nome}! Suas notas da semana (média ${s.media7}%) me deixaram um pouco preocupado. Que tal uma revisão com calma hoje? Errar faz parte, desistir não.`,
    ];
    return { tipo: "notas_baixas", referencia: `notas_baixas:${s.usuarioId}:${semanaISO(hoje)}`, texto: sorteio(textos, semente) + rodape(link) };
  }

  if (enviarParabens && s.sequencia >= MARCOS_SEQUENCIA[0] && s.diasSemEstudo !== null && s.diasSemEstudo <= 1) {
    const marco = MARCOS_SEQUENCIA.filter((m) => s.sequencia >= m).pop();
    const inicio = menosDias(hoje, s.sequencia - 1);
    const textos = [
      `${nome}, ${marco} dias seguidos de estudo! Estou pulando de alegria aqui, com a energia lá em cima. Continua nesse ritmo que a aprovação vem!`,
      `Parabéns, ${nome}! Você bateu ${marco} dias seguidos estudando. Que orgulho! Bora manter a sequência hoje também?`,
    ];
    return { tipo: "parabens", referencia: `parabens:${s.usuarioId}:${marco}:${inicio}`, texto: sorteio(textos, semente) + rodape(link) };
  }

  return null;
};

export const textoDuvidaRespondida = ({ nome, aula, link }) =>
  `Oi, ${nome || "tudo bem"}! O Aprovinho passando para avisar: a equipe respondeu a sua dúvida${aula ? ` sobre "${aula}"` : ""}. Corre lá para ver!${rodape(link)}`;

// Hora atual em Fortaleza (0–23) e se está dentro da janela permitida.
export const dentroDaJanela = (agora, horaInicio, horaFim) => {
  const h = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: "America/Fortaleza" }).format(agora)) % 24;
  return h >= horaInicio && h < horaFim;
};

// Avisos de cobrança (transacionais: saem mesmo para quem desligou o mascote).
export const textoCobranca = (tipo, { nome, fim, limite, valor, link, linkSite }) => {
  const n = nome || "tudo bem";
  const pagar = link ? `\n\nPague por aqui (Pix, boleto ou cartão): ${link}` : linkSite ? `\n\nVeja em: ${linkSite}` : "";
  switch (tipo) {
    case "cobranca_renovacao":
      return `Oi, ${n}! Aqui é o Aprovinho, da Mentoria Aprova. Seu acesso vai até ${fim}. Para continuar estudando sem interrupção, já deixei sua renovação pronta: ${valor}.${pagar}`;
    case "cobranca_atraso":
      return `${n}, seu acesso venceu em ${fim} e ainda não identificamos o pagamento. Você tem até ${limite} para pagar antes do bloqueio.${pagar}`;
    case "cobranca_atraso_cartao":
      return `${n}, não conseguimos cobrar a mensalidade no seu cartão. O Mercado Pago vai tentar de novo, mas, se precisar, atualize o cartão até ${limite} para não perder o acesso.${pagar}`;
    case "cobranca_recusada":
      return `${n}, o pagamento no seu cartão foi recusado. O Mercado Pago vai tentar de novo nos próximos dias. Se o cartão mudou, atualize para não perder o acesso.${pagar}`;
    case "cobranca_bloqueio":
      return `${n}, seu acesso à Mentoria Aprova foi pausado por falta de pagamento. Assim que o pagamento for confirmado, ele volta sozinho, na hora.${pagar}`;
    case "cobranca_confirmada":
      return `Pagamento confirmado, ${n}! Seu acesso está garantido até ${fim}. Bons estudos, estou torcendo por você!`;
    default:
      return null;
  }
};
