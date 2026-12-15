import { Op } from "sequelize";
import { sequelize } from "../database/connection.js";
import {
  Usuario, Matricula, Mentoria, ProgressoCiclo, Ciclo, Avaliacao, ObservacaoAluno, Notificacao, Assinatura, Pagamento, Plano, LogAuditoria, Disciplina, Meta,
} from "../models/index.js";
import { montarTrilha, rotuloMeta, hojeISO } from "./progressaoService.js";
import { hashSenha, gerarTokenRedefinicao } from "./authService.js";
import { esquecerUsuario, pode } from "../middlewares/auth.js";
import { resumo as resumoGamificacao } from "./gamificacaoService.js";
import { erroHttp, paginacao, respostaPaginada, somenteDigitos } from "../utils/http.js";
import { memo } from "../utils/cache.js";

const q = async (sql, replacements = {}) => (await sequelize.query(sql, { replacements }))[0];

// Mesmas faixas do painel antigo (menu Evasão).
const FAIXAS_INATIVIDADE = [
  { ate: 5, nivel: "atencao", rotulo: "1 a 5 dias" },
  { ate: 14, nivel: "risco", rotulo: "6 a 14 dias" },
  { ate: 30, nivel: "evasao", rotulo: "15 a 30 dias" },
  { ate: Infinity, nivel: "critico", rotulo: "Mais de 30 dias" },
];

// Última atividade real: login, prova, resposta ou vídeo.
const SQL_ULTIMA_ATIVIDADE = `
  SELECT u.id, GREATEST(
    u.ultimo_acesso_em,
    (SELECT MAX(GREATEST(a.iniciado_em, a.finalizado_em)) FROM avaliacoes a WHERE a.usuario_id = u.id),
    (SELECT MAX(v.updated_at) FROM video_progresso v WHERE v.usuario_id = u.id)
  ) AS ultima
  FROM usuarios u
  WHERE u.papel = 'ALUNO' AND u.status = 'ativo'
    AND EXISTS (SELECT 1 FROM matriculas m WHERE m.usuario_id = u.id AND m.status = 'ativa')`;

// Painel: todas as consultas em paralelo e resultado em cache (60 s, servido
// na hora e recalculado em segundo plano). Antes: ~3,4 s por abertura.
export const dashboard = () => memo("admin:dashboard", 60_000, calcularDashboard);

const calcularDashboard = async () => {
  const [[alunos], atividade, [estudos], [conclusao], mentorias, engajados, [financeiro], [receita], planos, serie, listaGargalos] = await Promise.all([
    q(`SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS novos_30d
         FROM usuarios WHERE papel = 'ALUNO'`),
    q(SQL_ULTIMA_ATIVIDADE),
    q(`SELECT COUNT(*) FILTER (WHERE status = 'finalizada' AND finalizado_em >= date_trunc('day', now() AT TIME ZONE 'America/Fortaleza') AT TIME ZONE 'America/Fortaleza')::int AS avaliacoes_hoje,
              COUNT(*) FILTER (WHERE status = 'aberta')::int AS avaliacoes_abertas,
              COUNT(*) FILTER (WHERE status = 'finalizada' AND aprovado AND finalizado_em >= now() - interval '30 days')::int AS aprovacoes_30d,
              COUNT(*) FILTER (WHERE status = 'finalizada' AND finalizado_em >= now() - interval '30 days')::int AS finalizadas_30d
         FROM avaliacoes`),
    q(`SELECT (SELECT COUNT(*) FROM progresso_ciclos pc JOIN matriculas m ON m.usuario_id = pc.usuario_id AND m.mentoria_id = pc.mentoria_id AND m.status = 'ativa'
                WHERE pc.aprovado OR pc.passado_direto)::int AS aprovados,
              (SELECT COUNT(*) FROM matriculas m JOIN ciclos c ON c.mentoria_id = m.mentoria_id AND c.status = 'ativo' WHERE m.status = 'ativa')::int AS previstos`),
    q(`SELECT me.id, me.nome, COUNT(DISTINCT m.usuario_id)::int AS alunos,
              COUNT(DISTINCT a.usuario_id) FILTER (WHERE a.finalizado_em >= now() - interval '30 days')::int AS ativos_30d
         FROM mentorias me
         JOIN matriculas m ON m.mentoria_id = me.id AND m.status = 'ativa'
         LEFT JOIN avaliacoes a ON a.mentoria_id = me.id AND a.usuario_id = m.usuario_id
        GROUP BY me.id, me.nome ORDER BY ativos_30d DESC, alunos DESC LIMIT 8`),
    q(`SELECT u.id, u.nome, x.respostas, x.acertos FROM (
         SELECT usuario_id, COUNT(*)::int AS respostas, COUNT(*) FILTER (WHERE acertou)::int AS acertos
           FROM avaliacao_questoes WHERE respondida_em >= now() - interval '30 days'
          GROUP BY usuario_id ORDER BY respostas DESC LIMIT 12) x
       JOIN usuarios u ON u.id = x.usuario_id AND u.papel = 'ALUNO' ORDER BY x.respostas DESC LIMIT 8`),
    q(`SELECT COUNT(*) FILTER (WHERE s.status = 'ativa')::int AS assinaturas_ativas,
              COUNT(*) FILTER (WHERE s.status = 'cancelada' AND s.cancelada_em >= now() - interval '30 days')::int AS canceladas_30d,
              COUNT(*) FILTER (WHERE s.status = 'inadimplente')::int AS inadimplentes,
              COUNT(*) FILTER (WHERE s.status = 'pendente')::int AS pendentes,
              COALESCE(SUM(s.valor_centavos::numeric / GREATEST(p.frequencia_meses, 1)) FILTER (WHERE s.status = 'ativa'), 0)::int AS mrr_centavos
         FROM assinaturas s JOIN planos p ON p.id = s.plano_id`),
    q(`SELECT COALESCE(SUM(valor_centavos) FILTER (WHERE status = 'approved' AND pago_em >= date_trunc('month', now())), 0)::int AS mes_centavos,
              COUNT(*) FILTER (WHERE status IN ('pending', 'in_process'))::int AS pagamentos_pendentes
         FROM pagamentos`),
    Plano.count(),
    // Série diária (30 dias): provas entregues, aprovações e alunos que estudaram.
    q(`SELECT to_char(d, 'YYYY-MM-DD') AS dia,
              COALESCE(x.provas, 0)::int AS provas, COALESCE(x.aprovadas, 0)::int AS aprovadas, COALESCE(x.alunos, 0)::int AS alunos
         FROM generate_series((now() AT TIME ZONE 'America/Fortaleza')::date - 29, (now() AT TIME ZONE 'America/Fortaleza')::date, interval '1 day') d
         LEFT JOIN (
           SELECT (finalizado_em AT TIME ZONE 'America/Fortaleza')::date AS dia, COUNT(*) AS provas,
                  COUNT(*) FILTER (WHERE aprovado) AS aprovadas, COUNT(DISTINCT usuario_id) AS alunos
             FROM avaliacoes WHERE status = 'finalizada' AND finalizado_em >= now() - interval '31 days' GROUP BY 1
         ) x ON x.dia = d::date ORDER BY d`),
    gargalos(),
  ]);

  const agora = Date.now();
  const dias = atividade.map((a) => (a.ultima ? Math.floor((agora - new Date(a.ultima).getTime()) / 86400_000) : null));
  const evasao = FAIXAS_INATIVIDADE.map((f, i) => ({
    ...f,
    ate: Number.isFinite(f.ate) ? f.ate : null,
    alunos: dias.filter((d) => (d === null ? f.ate === Infinity : d > (i ? FAIXAS_INATIVIDADE[i - 1].ate : 0) && d <= f.ate)).length,
  }));
  return {
    geradoEm: new Date(),
    alunos: {
      total: alunos.total,
      ativos7d: dias.filter((d) => d !== null && d <= 7).length,
      ativos30d: dias.filter((d) => d !== null && d <= 30).length,
      novos30d: alunos.novos_30d,
      comMatricula: atividade.length,
    },
    estudos: {
      ...estudos,
      taxaAprovacao30d: estudos.finalizadas_30d ? Math.round((estudos.aprovacoes_30d / estudos.finalizadas_30d) * 100) : null,
      taxaConclusao: conclusao.previstos ? Math.round((conclusao.aprovados / conclusao.previstos) * 100) : null,
    },
    serie,
    evasao,
    financeiro: { ...financeiro, receitaMesCentavos: receita.mes_centavos, pagamentosPendentes: receita.pagamentos_pendentes, configurado: planos > 0 },
    mentorias,
    engajados: engajados.map((e) => ({ ...e, aproveitamento: e.respostas ? Math.round((e.acertos / e.respostas) * 100) : 0 })),
    gargalos: listaGargalos.slice(0, 5),
  };
};

// Conteúdos com maior taxa de erro, ordenados pelo limite inferior do
// intervalo de Wilson (95%): pouco volume não domina o topo.
export const gargalos = (limite = 50) => memo("admin:gargalos", 5 * 60_000, calcularGargalos).then((l) => l.slice(0, limite));

const calcularGargalos = async () => {
  const linhas = await q(`
    SELECT c.id, c.nome, d.nome AS disciplina, COUNT(*)::int AS respostas, COUNT(*) FILTER (WHERE NOT aq.acertou)::int AS erros,
           COUNT(DISTINCT aq.usuario_id)::int AS alunos
      FROM avaliacao_questoes aq JOIN questoes qq ON qq.id = aq.questao_id JOIN conteudos c ON c.id = qq.conteudo_id
      LEFT JOIN disciplinas d ON d.id = qq.disciplina_id
     WHERE aq.resposta_aluno IS NOT NULL
     GROUP BY c.id, c.nome, d.nome HAVING COUNT(*) >= 5 AND COUNT(DISTINCT aq.usuario_id) >= 2`);
  const z = 1.96;
  return linhas
    .map((l) => {
      const n = l.respostas;
      const p = l.erros / n;
      const wilson = (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / (1 + (z * z) / n);
      return { ...l, taxaErro: Math.round(p * 1000) / 10, indice: Math.round(wilson * 1000) / 10 };
    })
    .sort((a, b) => b.indice - a.indice || b.respostas - a.respostas);
};

// Alunos em risco: inatividade + reprovações seguidas + baixo aproveitamento.
export const alunosEmRisco = () => memo("admin:risco", 2 * 60_000, calcularRisco);

const calcularRisco = async () => {
  const atividade = await q(SQL_ULTIMA_ATIVIDADE);
  const ultimos = new Map(atividade.map((a) => [a.id, a.ultima]));
  const reprovacoes = await q(`
    SELECT usuario_id, COUNT(*)::int AS seguidas FROM (
      SELECT usuario_id, aprovado, ROW_NUMBER() OVER (PARTITION BY usuario_id ORDER BY finalizado_em DESC) AS ordem,
             SUM(CASE WHEN aprovado THEN 1 ELSE 0 END) OVER (PARTITION BY usuario_id ORDER BY finalizado_em DESC ROWS UNBOUNDED PRECEDING) AS aprovacoes_ate_aqui
        FROM avaliacoes WHERE status = 'finalizada'
    ) x WHERE aprovacoes_ate_aqui = 0 GROUP BY usuario_id`);
  const aproveitamento = await q(`
    SELECT usuario_id, COUNT(*)::int AS respostas, COUNT(*) FILTER (WHERE acertou)::int AS acertos
      FROM avaliacao_questoes WHERE resposta_aluno IS NOT NULL AND respondida_em >= now() - interval '30 days' GROUP BY usuario_id`);
  const usuarios = await Usuario.findAll({ where: { id: [...ultimos.keys()] }, attributes: ["id", "nome", "email", "telefone"], raw: true });
  const rep = new Map(reprovacoes.map((r) => [r.usuario_id, r.seguidas]));
  const apr = new Map(aproveitamento.map((a) => [a.usuario_id, a]));
  const agora = Date.now();
  return usuarios
    .map((u) => {
      const ultima = ultimos.get(u.id);
      const diasSemAtividade = ultima ? Math.floor((agora - new Date(ultima).getTime()) / 86400_000) : null;
      const sinais = [];
      let pontos = 0;
      if (diasSemAtividade === null) { sinais.push("Nunca estudou na plataforma"); pontos += 4; }
      else if (diasSemAtividade >= 30) { sinais.push(`${diasSemAtividade} dias sem estudar`); pontos += 4; }
      else if (diasSemAtividade >= 15) { sinais.push(`${diasSemAtividade} dias sem estudar`); pontos += 3; }
      else if (diasSemAtividade >= 7) { sinais.push(`${diasSemAtividade} dias sem estudar`); pontos += 2; }
      const seguidas = rep.get(u.id) || 0;
      if (seguidas >= 4) { sinais.push(`${seguidas} reprovações seguidas`); pontos += 4; }
      else if (seguidas >= 2) { sinais.push(`${seguidas} reprovações seguidas`); pontos += 2; }
      const a = apr.get(u.id);
      if (a && a.respostas >= 15) {
        const taxa = Math.round((a.acertos / a.respostas) * 100);
        if (taxa < 45) { sinais.push(`Aproveitamento de ${taxa}% nos últimos 30 dias`); pontos += taxa < 30 ? 4 : 3; }
        else if (taxa < 60) { sinais.push(`Aproveitamento de ${taxa}% nos últimos 30 dias`); pontos += 2; }
      }
      const nivel = pontos >= 6 ? "critico" : pontos >= 4 ? "alto" : pontos >= 2 ? "medio" : null;
      return { ...u, diasSemAtividade, ultimaAtividade: ultima, sinais, pontos, nivel };
    })
    .filter((u) => u.nivel)
    .sort((a, b) => b.pontos - a.pontos);
};

// ------------------------------------------------------------------ alunos

// Só o ADMIN mexe em contas da equipe (senha, e-mail, bloqueio, link de senha).
const exigirAlvoPermitido = (usuario, autor) => {
  if (usuario.papel !== "ALUNO" && autor?.papel !== "ADMIN") throw erroHttp(403, "Só o administrador pode alterar contas da equipe.");
};
// Quem não edita alunos (ex.: professor) não vê CPF, endereço nem dados comerciais.
const ocultarSensiveis = (u, autor) => {
  if (pode(autor?.papel, "alunos:editar")) return u;
  const plano = typeof u.get === "function" ? u.get({ plain: true }) : { ...u };
  return { ...plano, cpf: plano.cpf ? `***.${String(plano.cpf).slice(3, 6)}.***-**` : null, endereco: null, crm: {} };
};

export const listarAlunos = async (query, autor) => {
  const pg = paginacao(query);
  const where = { papel: query.papel && autor?.papel === "ADMIN" ? query.papel : "ALUNO" };
  if (query.status) where.status = query.status;
  const busca = String(query.busca || "").trim();
  if (busca) {
    const digitos = somenteDigitos(busca);
    where[Op.or] = [
      { nome: { [Op.iLike]: `%${busca}%` } },
      { email: { [Op.iLike]: `%${busca}%` } },
      ...(digitos.length >= 4 ? [{ telefone: { [Op.like]: `%${digitos}%` } }, { cpf: { [Op.like]: `%${digitos}%` } }] : []),
    ];
  }
  const include = [{ model: Matricula, attributes: ["id", "mentoriaId", "status"], required: Boolean(query.mentoriaId), where: query.mentoriaId ? { mentoriaId: query.mentoriaId, status: "ativa" } : undefined, include: [{ model: Mentoria, attributes: ["id", "nome"] }] }];
  const resultado = await Usuario.findAndCountAll({ where, include, distinct: true, order: [[query.ordem === "acesso" ? "ultimoAcessoEm" : "createdAt", "DESC NULLS LAST"]], limit: pg.limit, offset: pg.offset });
  return respostaPaginada({ ...resultado, rows: resultado.rows.map((u) => ocultarSensiveis(u, autor)) }, pg);
};

export const detalheAluno = async (id, autor) => {
  const usuario = await Usuario.findByPk(id, { include: [{ model: Matricula, include: [{ model: Mentoria, attributes: ["id", "nome"] }] }] });
  if (!usuario) throw erroHttp(404, "Aluno não encontrado.");
  if (usuario.papel !== "ALUNO" && autor?.papel !== "ADMIN") throw erroHttp(403, "Só o administrador vê contas da equipe.");
  const [observacoes, avaliacoes, assinaturas, pagamentos, gamificacao, logs] = await Promise.all([
    ObservacaoAluno.findAll({ where: { usuarioId: id }, include: [{ model: Usuario, as: "autor", attributes: ["id", "nome"] }], order: [["createdAt", "DESC"]] }),
    Avaliacao.findAll({
      where: { usuarioId: id, status: "finalizada" }, order: [["finalizadoEm", "DESC"]], limit: 50,
      attributes: ["id", "percentual", "percentualOriginal", "aprovado", "acertos", "totalQuestoes", "finalizadoEm", "tentativaNumero", "origem", "verificada"],
      include: [{ model: Ciclo, attributes: ["id", "titulo", "tipo"], include: [{ model: Disciplina, attributes: ["nome"] }, { model: Meta, attributes: ["numero", "titulo", "ordem"] }] }],
    }),
    Assinatura.findAll({ where: { usuarioId: id }, include: [{ model: Plano, attributes: ["id", "nome"] }], order: [["createdAt", "DESC"]] }),
    Pagamento.findAll({ where: { usuarioId: id }, order: [["createdAt", "DESC"]], limit: 50 }),
    resumoGamificacao(id),
    LogAuditoria.findAll({ where: { entidade: "Usuario", entidadeId: String(id) }, order: [["createdAt", "DESC"]], limit: 30, include: [{ model: Usuario, attributes: ["id", "nome"] }] }),
  ]);
  const progresso = await Promise.all(
    usuario.Matriculas.filter((m) => m.status === "ativa").map(async (m) => {
      const t = await montarTrilha(id, m.mentoriaId);
      return { mentoriaId: m.mentoriaId, mentoria: m.Mentoria?.nome, progresso: t.progresso, proximoPasso: t.proximoPasso, metas: t.metas };
    }),
  );
  return {
    usuario: ocultarSensiveis(usuario, autor),
    progresso,
    observacoes,
    avaliacoes: avaliacoes.map((a) => ({ ...a.get({ plain: true }), meta: a.Ciclo?.Meta ? rotuloMeta(a.Ciclo.Meta) : null })),
    assinaturas,
    pagamentos,
    gamificacao,
    historico: logs,
  };
};

const camposAluno = (dados) => {
  const saida = {};
  if (dados.nome !== undefined) saida.nome = String(dados.nome).trim().slice(0, 255);
  if (dados.email !== undefined) saida.email = String(dados.email).trim().toLowerCase();
  if (dados.telefone !== undefined) saida.telefone = somenteDigitos(dados.telefone).slice(0, 20) || null;
  if (dados.cpf !== undefined) saida.cpf = somenteDigitos(dados.cpf).slice(0, 14) || null;
  if (dados.endereco !== undefined) saida.endereco = String(dados.endereco || "").slice(0, 2000) || null;
  if (dados.crm !== undefined && typeof dados.crm === "object") saida.crm = dados.crm;
  return saida;
};

export const criarAluno = async (dados, autor) => {
  const campos = camposAluno(dados);
  if (!campos.nome || !campos.email) throw erroHttp(422, "Nome e e-mail são obrigatórios.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(campos.email)) throw erroHttp(422, "E-mail inválido.");
  if (await Usuario.findOne({ where: { email: campos.email } })) throw erroHttp(409, "Já existe um cadastro com este e-mail.");
  const papel = dados.papel && autor.papel === "ADMIN" ? dados.papel : "ALUNO";
  return sequelize.transaction(async (transaction) => {
    const usuario = await Usuario.create({ ...campos, papel, senhaHash: await hashSenha(dados.senha), origem: "plataforma" }, { transaction });
    for (const mentoriaId of [].concat(dados.mentoriaIds || [])) {
      await Matricula.create({ usuarioId: usuario.id, mentoriaId, status: "ativa", dataInicio: hojeISO(), origem: "admin" }, { transaction });
    }
    return usuario;
  });
};

export const atualizarAluno = async (id, dados, autor) => {
  const usuario = await Usuario.findByPk(id);
  if (!usuario) throw erroHttp(404, "Aluno não encontrado.");
  exigirAlvoPermitido(usuario, autor);
  const campos = camposAluno(dados);
  if (campos.email && campos.email !== usuario.email && (await Usuario.findOne({ where: { email: campos.email } }))) throw erroHttp(409, "Já existe um cadastro com este e-mail.");
  // Só o ADMIN muda papel (no antigo, qualquer admin promovia qualquer um pelo formulário de aluno).
  if (dados.papel && autor.papel === "ADMIN" && dados.papel !== usuario.papel) campos.papel = dados.papel;
  if (dados.senha) Object.assign(campos, { senhaHash: await hashSenha(dados.senha), senhaFormato: "bcrypt", versaoSessao: usuario.versaoSessao + 1 });
  const antes = usuario.get({ plain: true });
  await usuario.update(campos);
  esquecerUsuario(usuario.id);
  return { usuario, alterados: Object.keys(campos).filter((k) => k !== "senhaHash" && antes[k] !== campos[k]) };
};

export const alterarStatusAluno = async (id, status, autor) => {
  if (!["ativo", "bloqueado"].includes(status)) throw erroHttp(422, "Status inválido.");
  const usuario = await Usuario.findByPk(id);
  if (!usuario) throw erroHttp(404, "Aluno não encontrado.");
  exigirAlvoPermitido(usuario, autor);
  if (usuario.id === autor?.id) throw erroHttp(422, "Você não pode bloquear a sua própria conta.");
  // Bloquear derruba as sessões abertas na hora.
  await usuario.update({ status, versaoSessao: status === "bloqueado" ? usuario.versaoSessao + 1 : usuario.versaoSessao });
  esquecerUsuario(usuario.id);
  return usuario;
};

export const linkRedefinicao = async (id, frontendUrl, autor) => {
  const usuario = await Usuario.findByPk(id);
  if (!usuario) throw erroHttp(404, "Aluno não encontrado.");
  exigirAlvoPermitido(usuario, autor);
  const token = await gerarTokenRedefinicao(id);
  return { link: `${frontendUrl.replace(/\/$/, "")}/redefinir-senha?token=${token}`, validoPorHoras: 2 };
};

export const salvarMatricula = async (usuarioId, { mentoriaId, status = "ativa", dataFim = null, observacoes }) => {
  if (!(await Mentoria.findByPk(mentoriaId))) throw erroHttp(404, "Mentoria não encontrada.");
  if (!["ativa", "pausada", "cancelada", "concluida"].includes(status)) throw erroHttp(422, "Status de matrícula inválido.");
  const existente = await Matricula.findOne({ where: { usuarioId, mentoriaId }, order: [["id", "DESC"]] });
  const hoje = hojeISO();
  if (existente) {
    // editadaPainel: a sincronização com o sistema antigo deixa de mexer nela.
    await existente.update({ status, dataFim: dataFim || (["cancelada", "concluida"].includes(status) ? hoje : null), observacoes: observacoes ?? existente.observacoes, editadaPainel: true });
    return existente;
  }
  return Matricula.create({ usuarioId, mentoriaId, status, dataInicio: hoje, dataFim, observacoes, origem: "admin" });
};

// Ações da equipe sobre uma etapa do aluno.
export const acaoNoCiclo = async (usuarioId, cicloId, acao, observacao) => {
  const ciclo = await Ciclo.findByPk(cicloId);
  if (!ciclo) throw erroHttp(404, "Etapa não encontrada.");
  const [progresso] = await ProgressoCiclo.findOrCreate({ where: { usuarioId, cicloId }, defaults: { usuarioId, cicloId, mentoriaId: ciclo.mentoriaId } });
  const mudancas = {
    liberar: { liberadoAdmin: true },
    bloquear: { liberadoAdmin: false, liberadoLegado: false },
    passar_direto: { passadoDireto: true, aprovado: true, concluidoEm: progresso.concluidoEm || new Date() },
    tentativa_extra: { tentativasExtras: progresso.tentativasExtras + 1 },
  }[acao];
  if (!mudancas) throw erroHttp(422, "Ação inválida.");
  await progresso.update({ ...mudancas, observacaoAdmin: observacao || progresso.observacaoAdmin, editadoPainel: true });
  return progresso;
};

export const adicionarObservacao = (usuarioId, autorId, texto) => {
  const t = String(texto || "").trim();
  if (!t) throw erroHttp(422, "Escreva a observação.");
  return ObservacaoAluno.create({ usuarioId, autorId, texto: t.slice(0, 5000) });
};

// Link de comunicado: caminho interno (/aluno/...) ou http(s); nada de "javascript:".
const linkSeguro = (link) => {
  const l = String(link || "").trim().slice(0, 300);
  return /^\/(?!\/)/.test(l) || /^https?:\/\//i.test(l) ? l : null;
};

// Comunicado dentro da plataforma (sino de notificações) para um ou vários alunos.
export const enviarComunicado = async ({ titulo, mensagem, link, usuarioIds, mentoriaId }) => {
  if (!titulo?.trim()) throw erroHttp(422, "Informe o título.");
  let ids = [].concat(usuarioIds || []).map(Number).filter(Boolean);
  if (!ids.length && mentoriaId) ids = (await Matricula.findAll({ where: { mentoriaId, status: "ativa" }, attributes: ["usuarioId"], raw: true })).map((m) => m.usuarioId);
  if (!ids.length && !mentoriaId) ids = (await Usuario.findAll({ where: { papel: "ALUNO", status: "ativo" }, attributes: ["id"], raw: true })).map((u) => u.id);
  ids = [...new Set(ids)];
  if (!ids.length) throw erroHttp(422, "Nenhum aluno encontrado para este envio.");
  await Notificacao.bulkCreate(ids.map((usuarioId) => ({ usuarioId, tipo: "comunicado", titulo: titulo.trim().slice(0, 200), mensagem: mensagem?.slice(0, 5000), link: linkSeguro(link) })));
  return { enviados: ids.length };
};

export const listarMentorias = async () => {
  const linhas = await q(`
    SELECT me.id, me.nome, me.banca, me.cargo, me.status, me.regras, me.imagem_url AS "imagemUrl",
           (SELECT COUNT(*) FROM metas mt WHERE mt.mentoria_id = me.id AND mt.status NOT IN ('removido_legado','inativa'))::int AS metas,
           (SELECT COUNT(*) FROM ciclos c WHERE c.mentoria_id = me.id AND c.status = 'ativo')::int AS ciclos,
           (SELECT COUNT(*) FROM matriculas m WHERE m.mentoria_id = me.id AND m.status = 'ativa')::int AS alunos
      FROM mentorias me WHERE me.status <> 'removido_legado' ORDER BY alunos DESC, me.nome`);
  return linhas;
};
