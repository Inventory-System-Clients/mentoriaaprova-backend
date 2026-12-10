import { z } from "zod";
import { Configuracao } from "../models/index.js";
import { erroHttp } from "../utils/http.js";

// Regras administráveis pelo painel (Configurações), sem mexer no código.
// Cada grupo tem padrão + validação; o banco guarda só o que o admin mudou.

const progressao = z.object({
  // Nota mínima de uma avaliação de ciclo para aprová-lo.
  percentualMinimoAvaliacao: z.number().min(0).max(100),
  // Fração dos ciclos de uma meta (por disciplina) que precisa estar aprovada
  // para liberar a etapa seguinte daquela disciplina. Briefing: 80%.
  percentualConclusaoMeta: z.number().min(1).max(100),
  // 0 = tentativas ilimitadas.
  maxTentativas: z.number().int().min(0).max(50),
  // Horas de espera entre uma tentativa reprovada e a próxima (0 = sem espera).
  esperaEntreTentativasHoras: z.number().min(0).max(720),
  // Sem bloqueio nenhum (mentorias abertas, como as #2 e #15 no sistema antigo).
  progressaoLivre: z.boolean(),
  // Exige assistir as videoaulas da etapa antes de liberar a avaliação.
  exigirVideoaulas: z.boolean(),
  percentualVideoConcluido: z.number().int().min(10).max(100),
  // Mantém aberto o que já estava liberado no sistema antigo.
  respeitarLiberacoesLegado: z.boolean(),
  // Segundos por questão no cronômetro (0 = sem cronômetro).
  segundosPorQuestao: z.number().int().min(0).max(1800),
  // Mostrar gabarito comentado logo após finalizar.
  mostrarGabaritoAoFinalizar: z.boolean(),
});

const gamificacao = z.object({
  ativa: z.boolean(),
  xpPorAcerto: z.number().int().min(0).max(1000),
  xpPorQuestaoRespondida: z.number().int().min(0).max(1000),
  xpAprovacaoCiclo: z.number().int().min(0).max(10000),
  xpAulaConcluida: z.number().int().min(0).max(10000),
  xpMetaConcluida: z.number().int().min(0).max(100000),
  metaDiariaXp: z.number().int().min(1).max(100000),
  metaDiariaQuestoes: z.number().int().min(0).max(1000),
  rankingAtivo: z.boolean(),
  rankingMostrarNomeCompleto: z.boolean(),
  mascoteAtivo: z.boolean(),
  mascoteDiasSaudade: z.number().int().min(1).max(60),
});

const cobranca = z.object({
  diasAvisoVencimento: z.number().int().min(0).max(30),
  diasToleranciaInadimplencia: z.number().int().min(0).max(60),
  bloquearAcessoInadimplente: z.boolean(),
  tentativasRecobranca: z.number().int().min(0).max(10),
  intervaloRecobrancaDias: z.number().int().min(1).max(30),
});

const plataforma = z.object({
  nome: z.string().min(1).max(80),
  emailSuporte: z.string().email().or(z.literal("")),
  whatsappSuporte: z.string().max(20),
  marcaDaguaVideo: z.boolean(),
  sessoesSimultaneas: z.number().int().min(1).max(10),
});

const whatsapp = z.object({
  ativo: z.boolean(),
  modoSimulacao: z.boolean(),
  horaInicio: z.number().int().min(0).max(23),
  horaFim: z.number().int().min(1).max(24),
  maxPorAlunoSemana: z.number().int().min(1).max(14),
  maxPorDia: z.number().int().min(1).max(5000),
  segundosEntreEnvios: z.number().int().min(3).max(600),
  enviarSaudade: z.boolean(),
  enviarNotasBaixas: z.boolean(),
  enviarParabens: z.boolean(),
  avisarDuvidaRespondida: z.boolean(),
  avisosCobranca: z.boolean(),
});

// Pesos da pontuação do ranking de cada mentoria.
const ranking = z.object({
  periodoDias: z.number().int().min(7).max(365),
  pontosPorMinutoAula: z.number().min(0).max(100),
  pontosPorDiaAtivo: z.number().min(0).max(1000),
  pontosPorProva: z.number().min(0).max(1000),
  pontosPorAprovacao: z.number().min(0).max(1000),
  pontosPorAcerto: z.number().min(0).max(100),
  pontosPorDuvida: z.number().min(0).max(1000),
  pontosPorResumo: z.number().min(0).max(1000),
  limiteDuvidas: z.number().int().min(0).max(1000),
  limiteResumos: z.number().int().min(0).max(1000),
});

// Banco que recebe as vendas novas (assinaturas antigas seguem no banco delas).
const pagamentos = z.object({ provedor: z.enum(["mercadopago", "sumup"]) });

export const GRUPOS = {
  progressao: {
    schema: progressao,
    padrao: {
      percentualMinimoAvaliacao: 80,
      percentualConclusaoMeta: 80,
      maxTentativas: 0,
      esperaEntreTentativasHoras: 0,
      progressaoLivre: false,
      exigirVideoaulas: false,
      percentualVideoConcluido: 90,
      respeitarLiberacoesLegado: true,
      segundosPorQuestao: 0,
      mostrarGabaritoAoFinalizar: true,
    },
  },
  gamificacao: {
    schema: gamificacao,
    padrao: {
      ativa: true,
      xpPorAcerto: 10,
      xpPorQuestaoRespondida: 2,
      xpAprovacaoCiclo: 100,
      xpAulaConcluida: 30,
      xpMetaConcluida: 500,
      metaDiariaXp: 150,
      metaDiariaQuestoes: 20,
      rankingAtivo: true,
      rankingMostrarNomeCompleto: false,
      mascoteAtivo: true,
      mascoteDiasSaudade: 3,
    },
  },
  cobranca: {
    schema: cobranca,
    padrao: { diasAvisoVencimento: 5, diasToleranciaInadimplencia: 2, bloquearAcessoInadimplente: true, tentativasRecobranca: 3, intervaloRecobrancaDias: 2 },
  },
  pagamentos: { schema: pagamentos, padrao: { provedor: "mercadopago" } },
  whatsapp: {
    schema: whatsapp,
    padrao: {
      ativo: false, modoSimulacao: true, horaInicio: 9, horaFim: 20, maxPorAlunoSemana: 2, maxPorDia: 300, segundosEntreEnvios: 20,
      enviarSaudade: true, enviarNotasBaixas: true, enviarParabens: true, avisarDuvidaRespondida: true, avisosCobranca: true,
    },
  },
  ranking: {
    schema: ranking,
    padrao: {
      periodoDias: 30, pontosPorMinutoAula: 1, pontosPorDiaAtivo: 10, pontosPorProva: 5, pontosPorAprovacao: 20, pontosPorAcerto: 1,
      pontosPorDuvida: 15, pontosPorResumo: 10, limiteDuvidas: 20, limiteResumos: 30,
    },
  },
  plataforma: {
    schema: plataforma,
    padrao: { nome: "Mentoria Aprova", emailSuporte: "", whatsappSuporte: "", marcaDaguaVideo: true, sessoesSimultaneas: 2 },
  },
};

// Cache curto em memória: as regras são lidas em toda avaliação.
const cache = new Map();
const TTL_MS = 30_000;

export const lerGrupo = async (grupo) => {
  const def = GRUPOS[grupo];
  if (!def) throw erroHttp(404, "Grupo de configuração inexistente.");
  const emCache = cache.get(grupo);
  if (emCache && emCache.ate > Date.now()) return emCache.valor;
  const linha = await Configuracao.findByPk(grupo);
  const valor = { ...def.padrao, ...(linha?.valor || {}) };
  cache.set(grupo, { valor, ate: Date.now() + TTL_MS });
  return valor;
};

export const salvarGrupo = async (grupo, dados, usuarioId) => {
  const def = GRUPOS[grupo];
  if (!def) throw erroHttp(404, "Grupo de configuração inexistente.");
  const atual = await lerGrupo(grupo);
  const resultado = def.schema.safeParse({ ...atual, ...dados });
  if (!resultado.success) throw erroHttp(422, "Configuração inválida.", resultado.error.flatten().fieldErrors);
  await Configuracao.upsert({ chave: grupo, valor: resultado.data, atualizadoPor: usuarioId });
  cache.delete(grupo);
  return resultado.data;
};

export const lerTodas = async () => Object.fromEntries(await Promise.all(Object.keys(GRUPOS).map(async (g) => [g, await lerGrupo(g)])));

// Regras efetivas de uma mentoria: global ← regras da mentoria.
const CHAVES_POR_MENTORIA = ["percentualMinimoAvaliacao", "percentualConclusaoMeta", "maxTentativas", "esperaEntreTentativasHoras", "progressaoLivre", "exigirVideoaulas", "segundosPorQuestao"];
export const regrasDaMentoria = async (mentoria) => {
  const global = await lerGrupo("progressao");
  const proprias = Object.fromEntries(Object.entries(mentoria?.regras || {}).filter(([k, v]) => CHAVES_POR_MENTORIA.includes(k) && v !== null && v !== undefined));
  return { ...global, ...proprias };
};

export const validarRegrasMentoria = (regras) => {
  const parcial = progressao.pick(Object.fromEntries(CHAVES_POR_MENTORIA.map((k) => [k, true]))).partial();
  const r = parcial.safeParse(regras || {});
  if (!r.success) throw erroHttp(422, "Regras da mentoria inválidas.", r.error.flatten().fieldErrors);
  return r.data;
};
