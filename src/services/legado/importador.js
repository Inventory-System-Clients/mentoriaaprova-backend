import { Op } from "sequelize";
import { sequelize } from "../../database/connection.js";
import { INICIO_IDS_NOVOS, INICIO_IDS_AULAS_NOVAS, ajustarSequencias } from "../../database/migrate.js";
import {
  Usuario, Carreira, Mentoria, Disciplina, Conteudo, DisciplinaConteudo, Meta, MetaDisciplina, MetaDisciplinaConteudo,
  Ciclo, CicloConteudo, Matricula, ProgressoCiclo, Recurso, RecursoVinculo, Aula, VideoProgresso,
  Banca, Orgao, Questao, Avaliacao, AvaliacaoQuestao, SincronizacaoLegado,
} from "../../models/index.js";
import * as legado from "./cliente.js";
import { int, intOuZero, num, bool, texto, data, dataSimples, json, digitos, prestoId } from "./conversores.js";

// Importação e sincronização contínua (só leitura) do sistema antigo.
//
// - Os ids do sistema antigo são preservados (< 10.000.000); o que nasce aqui
//   usa ids a partir de 10.000.000, então os dois lados nunca colidem.
// - Estrutura pedagógica e matrículas: leitura completa a cada execução; o que
//   sumiu de lá é marcado "removido_legado" (nunca apagado, há progresso ligado).
// - Tabelas grandes (avaliações, respostas, progresso de vídeo): incremental
//   por updated_at/created_at desde a última sincronização bem-sucedida.
// - Notas de avaliações antigas são RECALCULADAS pelo gabarito: no sistema
//   antigo o navegador mandava o "acertou" e o servidor só somava.

const LOTE = 1000;

const upsert = async (Model, linhas, { conflito = ["id"], excluirDoUpdate = ["id", "createdAt"] } = {}) => {
  if (!linhas.length) return 0;
  const campos = Object.keys(linhas[0]).filter((c) => !excluirDoUpdate.includes(c) && !conflito.includes(c));
  for (let i = 0; i < linhas.length; i += LOTE) {
    await Model.bulkCreate(linhas.slice(i, i + LOTE), {
      updateOnDuplicate: [...campos, "updatedAt"].filter((c) => Model.rawAttributes[c]),
      conflictAttributes: conflito,
      validate: false,
      hooks: false,
    });
  }
  return linhas.length;
};

// Campo que marca o que a equipe alterou no painel (Mentoria/Meta: editadaPainel;
// Ciclo/Recurso: editadoPainel). Esses registros ficam como a equipe deixou.
const campoEditado = (Model) => ["editadaPainel", "editadoPainel"].find((c) => Model.rawAttributes[c]);
const idsEditados = async (Model) => {
  const campo = campoEditado(Model);
  if (!campo) return new Set();
  return new Set((await Model.findAll({ where: { [campo]: true }, attributes: ["id"], raw: true })).map((r) => r.id));
};
// Tira das linhas do antigo as que a equipe já alterou aqui.
const semEditados = async (Model, linhas) => {
  const editados = await idsEditados(Model);
  return editados.size ? linhas.filter((l) => !editados.has(l.id)) : linhas;
};

// Marca como removidos os registros vindos do antigo que não existem mais lá
// (menos os alterados no painel, que passaram a ser da plataforma nova).
const marcarRemovidos = async (Model, idsVistos, campoStatus = "status") => {
  if (!Model.rawAttributes[campoStatus]) return 0;
  const campo = campoEditado(Model);
  const [qtd] = await Model.update(
    { [campoStatus]: "removido_legado" },
    { where: { id: { [Op.lt]: INICIO_IDS_NOVOS, [Op.notIn]: idsVistos.length ? idsVistos : [0] }, [campoStatus]: { [Op.ne]: "removido_legado" }, ...(campo ? { [campo]: false } : {}) } },
  );
  return qtd;
};

const lerTudo = async (tabela, opcoes) => {
  const todas = [];
  await legado.lerTabela(tabela, async (linhas) => { todas.push(...linhas); }, opcoes);
  return todas;
};

// ---------------------------------------------------------------- usuários

const PAPEL = { administrator: "ADMIN", editor: "GESTOR", author: "PROFESSOR", shop_manager: "ATENDENTE" };

const importarUsuarios = async (resumo) => {
  const alunos = await lerTudo("ma_alunos");
  const alunoPorUser = new Map(alunos.filter((a) => int(a.user_id)).map((a) => [int(a.user_id), a]));
  const mapaAlunoId = new Map(alunos.map((a) => [int(a.id), int(a.user_id) || int(a.id)]));

  const existentes = new Map((await Usuario.scope("comSenha").findAll({ attributes: ["id", "email", "senhaFormato"] })).map((u) => [u.id, u]));
  const emailsNovos = new Map(
    [...existentes.values()].filter((u) => u.id >= INICIO_IDS_NOVOS).map((u) => [u.email, u.id]),
  );

  let conflitos = 0;
  const linhas = [];
  await legado.lerUsuarios(async (lote) => {
    for (const u of lote) {
      const id = int(u.ID);
      const email = String(u.user_email || "").trim().toLowerCase();
      if (!email) continue;
      if (emailsNovos.has(email)) { conflitos++; continue; }
      const m = u.meta || {};
      const a = alunoPorUser.get(id) || {};
      const atual = existentes.get(id);
      const papel = (u.roles || []).map((r) => PAPEL[r]).find(Boolean) || "ALUNO";
      const crm = Object.fromEntries(Object.entries(a).filter(([k, v]) => k.startsWith("crm_") && texto(v)).map(([k, v]) => [k.slice(4), v]));
      const nome = texto(a.nome) || [texto(m.first_name), texto(m.last_name)].filter(Boolean).join(" ") || texto(u.display_name) || email;
      const statusLegado = String(a.status || "").toLowerCase();
      const linha = {
        id,
        nome,
        email,
        papel,
        status: ["bloqueado", "inativo", "suspenso"].includes(statusLegado) ? "bloqueado" : "ativo",
        telefone: digitos(a.telefone || m.ma_telefone || m.telefone || m.billing_phone)?.slice(0, 20) || null,
        cpf: digitos(a.cpf || m.ma_cpf || m.cpf)?.slice(0, 14) || null,
        endereco: texto(a.endereco || m.ma_endereco),
        crm,
        legadoLogin: texto(u.user_login),
        origem: "legado",
        ultimoAcessoEm: m.ultimo_login_ts ? new Date(Number(m.ultimo_login_ts) * 1000) : null,
        createdAt: data(u.user_registered) || new Date(),
      };
      // Senha: enquanto o aluno não entrou na plataforma nova, acompanha a do
      // sistema antigo (ele pode ter trocado lá). Depois do 1º login, a nossa vale.
      if (!atual || atual.senhaFormato === "wordpress") {
        linha.senhaHash = u.user_pass;
        linha.senhaFormato = "wordpress";
      }
      linhas.push(linha);
    }
  });
  const comSenha = linhas.filter((l) => l.senhaHash);
  const semSenha = linhas.filter((l) => !l.senhaHash);
  // Bloqueio e papel são decididos na plataforma nova depois da importação.
  await upsert(Usuario, comSenha, { excluirDoUpdate: ["id", "createdAt", "ultimoAcessoEm", "status", "papel"] });
  // Já entraram na plataforma nova: a senha atual (bcrypt) fica intocada. O valor
  // abaixo só satisfaz o NOT NULL do INSERT; a linha sempre existe e senhaHash
  // está fora do UPDATE, então ele nunca é gravado.
  await upsert(
    Usuario,
    semSenha.map((l) => ({ ...l, senhaHash: "!", senhaFormato: "bcrypt" })),
    // Quem já entrou aqui cuida do próprio cadastro (telefone, CPF, endereço…).
    { excluirDoUpdate: ["id", "createdAt", "ultimoAcessoEm", "senhaHash", "senhaFormato", "status", "papel", "nome", "email", "telefone", "cpf", "endereco"] },
  );
  resumo.usuarios = { lidos: linhas.length, conflitosEmail: conflitos };
  return { mapaAlunoId };
};

// ------------------------------------------------------- estrutura pedagógica

const importarEstrutura = async (resumo, midias) => {
  const carreiras = await lerTudo("ma_carreiras");
  const mentorias = await lerTudo("ma_mentorias");
  const disciplinas = await lerTudo("ma_disciplinas");

  const idsImagem = [
    ...carreiras.map((c) => int(c.imagem_id)),
    ...mentorias.flatMap((m) => [int(m.imagem_id), int(m.imagem_vertical_id)]),
    ...disciplinas.flatMap((d) => [int(d.imagem_id), int(d.imagem_horizontal_id)]),
  ].filter(Boolean);
  Object.assign(midias, await legado.lerMidias([...new Set(idsImagem)]));
  const img = (v) => midias[int(v)] || null;

  await upsert(Carreira, carreiras.map((c) => ({ id: int(c.id), nome: c.nome, descricao: texto(c.descricao), imagemUrl: img(c.imagem_id), nivelConcurso: texto(c.nivel_concurso), status: c.status || "ativa" })));
  await marcarRemovidos(Carreira, carreiras.map((c) => int(c.id)));

  await upsert(Mentoria, await semEditados(Mentoria, mentorias.map((m) => ({
    id: int(m.id), carreiraId: int(m.carreira_id), nome: m.nome, descricao: texto(m.descricao), imagemUrl: img(m.imagem_id), imagemVerticalUrl: img(m.imagem_vertical_id),
    banca: texto(m.banca), cargo: texto(m.cargo), nivelConcurso: texto(m.nivel_concurso), tipo: m.tipo_mentoria || "completa", status: m.status || "ativa",
  }))), { excluirDoUpdate: ["id", "createdAt", "regras", "professorId", "videoApresentacao", "faq", "editadaPainel"] });
  await marcarRemovidos(Mentoria, mentorias.map((m) => int(m.id)));

  await upsert(Disciplina, disciplinas.map((d) => ({ id: int(d.id), nome: d.nome, descricao: texto(d.descricao), cor: texto(d.cor), imagemUrl: img(d.imagem_horizontal_id) || img(d.imagem_id), status: d.status || "ativo" })));
  await marcarRemovidos(Disciplina, disciplinas.map((d) => int(d.id)));

  const conteudos = await lerTudo("ma_conteudos");
  await upsert(Conteudo, conteudos.map((c) => ({ id: int(c.id), disciplinaPrincipalId: int(c.disciplina_principal_id), parentId: int(c.parent_id), nome: c.nome, descricao: texto(c.descricao), status: c.status || "ativo" })));
  await marcarRemovidos(Conteudo, conteudos.map((c) => int(c.id)));

  const dc = await lerTudo("ma_disciplina_conteudos");
  await upsert(DisciplinaConteudo, dc.map((r) => ({ id: int(r.id), disciplinaId: int(r.disciplina_id), conteudoId: int(r.conteudo_id), tipoVinculo: r.tipo_vinculo || "principal", ordem: intOuZero(r.ordem), status: r.status || "ativo" })));
  await marcarRemovidos(DisciplinaConteudo, dc.map((r) => int(r.id)));

  const metas = await lerTudo("ma_metas");
  await upsert(Meta, await semEditados(Meta, metas.map((m) => ({ id: int(m.id), mentoriaId: int(m.mentoria_id), numero: intOuZero(m.numero), ordem: intOuZero(m.ordem), titulo: texto(m.titulo), descricao: texto(m.descricao), status: m.status || "ativa" }))), { excluirDoUpdate: ["id", "createdAt", "editadaPainel"] });
  await marcarRemovidos(Meta, metas.map((m) => int(m.id)));

  const md = await lerTudo("ma_meta_disciplinas");
  await upsert(MetaDisciplina, md.map((r) => ({ id: int(r.id), metaId: int(r.meta_id), disciplinaId: int(r.disciplina_id), modo: r.modo || "ativa", ordem: intOuZero(r.ordem), status: r.status || "ativa" })));
  await marcarRemovidos(MetaDisciplina, md.map((r) => int(r.id)));

  const mdc = await lerTudo("ma_meta_disciplina_conteudos");
  await upsert(MetaDisciplinaConteudo, mdc.map((r) => ({ id: int(r.id), metaDisciplinaId: int(r.meta_disciplina_id), conteudoId: int(r.conteudo_id), ordem: intOuZero(r.ordem), status: r.status || "ativo" })));
  await marcarRemovidos(MetaDisciplinaConteudo, mdc.map((r) => int(r.id)));

  // Ciclos: "arquivado" lá continua arquivado aqui. percentual_minimo e
  // max_tentativas do antigo eram sempre 80/3 regravados pelo gerador, então
  // não são copiados: valem as regras administráveis (mentoria / global).
  const ciclos = await lerTudo("ma_ciclos");
  const ciclosEditados = await idsEditados(Ciclo);
  await upsert(Ciclo, ciclos.filter((c) => !ciclosEditados.has(int(c.id))).map((c) => ({
    id: int(c.id), mentoriaId: int(c.mentoria_id), metaId: int(c.meta_id), metaDisciplinaId: int(c.meta_disciplina_id), disciplinaId: int(c.disciplina_id),
    conteudoId: int(c.conteudo_id) || null, tipo: c.tipo_ciclo || "conteudo", titulo: texto(c.titulo), questoesPrevistas: intOuZero(c.questoes_previstas),
    ordem: intOuZero(c.ordem), status: c.status === "arquivado" ? "arquivado" : "ativo",
  })), { excluirDoUpdate: ["id", "createdAt", "percentualMinimo", "maxTentativas", "editadoPainel"] });
  await marcarRemovidos(Ciclo, ciclos.map((c) => int(c.id)));

  // Conteúdos de cada ciclo: a tabela não tem status e vem inteira. Quando o
  // antigo reorganiza um ciclo, o mesmo par (ciclo, conteúdo) volta com outro
  // id e esbarrava na chave única daqui, derrubando a sincronização. Então a
  // cópia local espelha a lista: some o que saiu de lá, entra o que chegou.
  const cc = await lerTudo("ma_ciclo_conteudos");
  const porPar = new Map();
  for (const r of cc) {
    const linha = { id: int(r.id), cicloId: int(r.ciclo_id), conteudoId: int(r.conteudo_id), disciplinaId: int(r.disciplina_id), quantidadeQuestoes: intOuZero(r.quantidade_questoes), ordem: intOuZero(r.ordem) };
    if (!linha.id || !linha.cicloId || !linha.conteudoId || ciclosEditados.has(linha.cicloId)) continue;
    const par = `${linha.cicloId}:${linha.conteudoId}`;
    if (!porPar.has(par) || porPar.get(par).id < linha.id) porPar.set(par, linha);
  }
  const ccLinhas = [...porPar.values()];
  if (ccLinhas.length) {
    await sequelize.transaction(async (transaction) => {
      // Os conteúdos das etapas alteradas no painel ficam como a equipe deixou.
      await CicloConteudo.destroy({ where: { id: { [Op.lt]: INICIO_IDS_NOVOS, [Op.notIn]: ccLinhas.map((l) => l.id) }, ...(ciclosEditados.size ? { cicloId: { [Op.notIn]: [...ciclosEditados] } } : {}) }, transaction });
      for (let i = 0; i < ccLinhas.length; i += LOTE) {
        await CicloConteudo.bulkCreate(ccLinhas.slice(i, i + LOTE), {
          updateOnDuplicate: ["cicloId", "conteudoId", "disciplinaId", "quantidadeQuestoes", "ordem", "updatedAt"], validate: false, hooks: false, transaction,
        });
      }
    });
  }

  resumo.estrutura = { carreiras: carreiras.length, mentorias: mentorias.length, disciplinas: disciplinas.length, conteudos: conteudos.length, metas: metas.length, ciclos: ciclos.length };
};

// ----------------------------------------------------------- matrículas

const STATUS_MATRICULA = { ativo: "ativa", matriculado: "ativa", matriculada: "ativa", "": "ativa" };

const importarMatriculas = async (resumo, mapaAlunoId) => {
  const mats = await lerTudo("ma_matriculas");
  const linhas = mats
    .map((m) => ({
      id: int(m.id),
      usuarioId: int(m.user_id) || mapaAlunoId.get(int(m.aluno_id)) || null,
      mentoriaId: int(m.mentoria_id),
      status: STATUS_MATRICULA[String(m.status || "").toLowerCase()] || m.status,
      dataInicio: dataSimples(m.data_inicio),
      dataFim: dataSimples(m.data_fim),
      origem: texto(m.origem) || "legado",
      observacoes: texto(m.observacoes),
      createdAt: data(m.created_at) || new Date(),
    }))
    .filter((m) => m.usuarioId && m.mentoriaId);
  // Matrícula ligada a uma assinatura da plataforma nova passa a ser
  // controlada pelo pagamento: o sistema antigo não altera mais status nem
  // datas dela (senão o aluno pagava e perdia o acesso na sincronização
  // seguinte, se lá a matrícula estivesse vencida).
  const daAssinatura = new Set((await Matricula.findAll({ where: { [Op.or]: [{ assinaturaId: { [Op.ne]: null } }, { editadaPainel: true }] }, attributes: ["id"], raw: true })).map((m) => m.id));
  const doLegado = linhas.filter((m) => !daAssinatura.has(m.id));
  await upsert(Matricula, doLegado, { excluirDoUpdate: ["id", "createdAt", "assinaturaId"] });
  await marcarRemovidos(Matricula, [...linhas.map((m) => m.id), ...daAssinatura]);
  resumo.matriculas = doLegado.length;
  resumo.matriculasDeAssinatura = linhas.length - doLegado.length;
};

// ------------------------------------------------------------- questões

const importarQuestoes = async (resumo, desde) => {
  const bancas = await lerTudo("ma_bancas");
  await upsert(Banca, bancas.map((b) => ({ id: int(b.id), nome: b.nome, status: b.status || "ativo" })));
  const orgaos = await lerTudo("ma_orgaos");
  await upsert(Orgao, orgaos.map((o) => ({ id: int(o.id), nome: o.nome, sigla: texto(o.sigla), status: o.status || "ativo" })));

  let total = 0;
  await legado.lerTabela("ma_questoes", async (lote) => {
    const linhas = lote.map((q) => {
      const tipo = q.tipo_questao || "me5";
      const alternativas = {};
      if (tipo === "ce") {
        alternativas.certo = "Certo";
        alternativas.errado = "Errado";
      } else {
        for (const letra of ["a", "b", "c", "d", "e"]) if (texto(q[`alternativa_${letra}`])) alternativas[letra.toUpperCase()] = q[`alternativa_${letra}`];
      }
      const resposta = texto(q.resposta_correta);
      return {
        id: int(q.id), codigo: texto(q.codigo), fonte: texto(q.fonte) || "manual", disciplinaId: int(q.disciplina_id), conteudoId: int(q.conteudo_id),
        bancaId: int(q.banca_id), orgaoId: int(q.orgao_id), banca: texto(q.banca || q.banca_nome_importada), orgao: texto(q.orgao || q.orgao_nome_importada),
        cargo: texto(q.cargo), ano: texto(q.ano), tipo, enunciado: q.enunciado, textoRelacionado: texto(q.texto_relacionado), alternativas,
        respostaCorreta: resposta ? (tipo === "ce" ? resposta.toLowerCase() : resposta.toUpperCase()) : null,
        comentario: texto(q.comentario), imagens: json(q.imagens_json, []), status: q.status || "ativa",
        createdAt: data(q.created_at) || new Date(),
      };
    });
    total += await upsert(Questao, linhas, { excluirDoUpdate: ["id", "createdAt", "dificuldade"] });
  }, { desde });
  resumo.questoes = total;
};

// ------------------------------------------------- avaliações e progresso

const importarAvaliacoes = async (resumo, mapaAlunoId, desde) => {
  const usuarioDe = (r) => int(r.user_id) || mapaAlunoId.get(int(r.aluno_id)) || int(r.aluno_id);

  let avaliacoes = 0;
  await legado.lerTabela("ma_avaliacoes", async (lote) => {
    avaliacoes += await upsert(Avaliacao, lote.map((a) => ({
      id: int(a.id), usuarioId: usuarioDe(a), mentoriaId: int(a.mentoria_id), cicloId: int(a.ciclo_id), tipo: "ciclo",
      tentativaNumero: int(a.tentativa_numero) || 1, status: a.status === "finalizada" ? "finalizada" : a.status || "aberta",
      totalQuestoes: intOuZero(a.total_questoes), respondidas: intOuZero(a.total_respondidas), acertos: intOuZero(a.total_acertos), erros: intOuZero(a.total_erros),
      percentual: num(a.percentual), percentualOriginal: num(a.percentual), aprovado: bool(a.aprovado), iniciadoEm: data(a.iniciado_em), finalizadoEm: data(a.finalizado_em),
      origem: "legado", verificada: false, createdAt: data(a.created_at) || new Date(),
    })), { excluirDoUpdate: ["id", "createdAt", "percentualMinimo", "tempoLimiteSegundos"] });
  }, { desde });

  let itens = 0;
  await legado.lerTabela("ma_avaliacao_questoes", async (lote) => {
    itens += await upsert(AvaliacaoQuestao, lote.map((q) => ({
      avaliacaoId: int(q.avaliacao_id), questaoId: int(q.questao_id), usuarioId: usuarioDe(q), conteudoId: int(q.conteudo_id), ordem: intOuZero(q.ordem),
    })), { conflito: ["avaliacaoId", "questaoId"], excluirDoUpdate: ["createdAt", "respostaAluno", "acertou", "respondidaEm"] });
  }, { desde });

  let respostas = 0;
  await legado.lerTabela("ma_avaliacao_respostas", async (lote) => {
    const linhas = lote.filter((r) => bool(r.respondida) && texto(r.resposta_aluno)).map((r) => ({
      avaliacaoId: int(r.avaliacao_id), questaoId: int(r.questao_id), usuarioId: usuarioDe(r),
      respostaAluno: texto(r.resposta_aluno), respondidaEm: data(r.updated_at) || data(r.created_at),
    }));
    respostas += await upsert(AvaliacaoQuestao, linhas, { conflito: ["avaliacaoId", "questaoId"], excluirDoUpdate: ["createdAt", "ordem", "conteudoId", "acertou"] });
  }, { desde });

  resumo.avaliacoes = { avaliacoes, itens, respostas, ...(await recalcularNotasLegado()) };
};

// Recalcula "acertou" e a nota de cada avaliação antiga pelo gabarito do banco.
const recalcularNotasLegado = async () => {
  // Certo/Errado: o antigo gravava a resposta como letra (A = certo, B = errado).
  await sequelize.query(`
    UPDATE avaliacao_questoes aq SET resposta_aluno = CASE upper(trim(aq.resposta_aluno))
        WHEN 'A' THEN 'certo' WHEN 'C' THEN 'certo' WHEN 'CERTO' THEN 'certo'
        WHEN 'B' THEN 'errado' WHEN 'E' THEN 'errado' WHEN 'ERRADO' THEN 'errado'
        ELSE aq.resposta_aluno END
    FROM questoes q
    WHERE q.id = aq.questao_id AND q.tipo = 'ce' AND aq.resposta_aluno IS NOT NULL
      AND aq.resposta_aluno NOT IN ('certo', 'errado')`);

  await sequelize.query(`
    UPDATE avaliacao_questoes aq SET acertou = (
      CASE WHEN aq.resposta_aluno IS NULL THEN NULL
           ELSE lower(trim(aq.resposta_aluno)) = lower(trim(q.resposta_correta)) END)
    FROM questoes q
    WHERE q.id = aq.questao_id AND q.resposta_correta IS NOT NULL
      AND aq.avaliacao_id IN (SELECT id FROM avaliacoes WHERE origem = 'legado')`);

  const [divergentes] = await sequelize.query(`
    WITH notas AS (
      SELECT a.id,
             a.aprovado AS aprovado_antigo,
             GREATEST(a.total_questoes, COUNT(aq.id)) AS total,
             COUNT(*) FILTER (WHERE aq.resposta_aluno IS NOT NULL) AS respondidas,
             COUNT(*) FILTER (WHERE aq.acertou) AS acertos
      FROM avaliacoes a JOIN avaliacao_questoes aq ON aq.avaliacao_id = a.id
      WHERE a.origem = 'legado' AND a.status = 'finalizada'
      GROUP BY a.id
    ), atualizadas AS (
      UPDATE avaliacoes a SET
        respondidas = n.respondidas,
        acertos = n.acertos,
        erros = n.total - n.acertos,
        percentual = CASE WHEN n.total > 0 THEN ROUND(n.acertos * 100.0 / n.total, 2) ELSE 0 END,
        verificada = true
      FROM notas n WHERE n.id = a.id
      RETURNING a.id, a.percentual, n.aprovado_antigo
    )
    SELECT COUNT(*)::int AS verificadas,
           COUNT(*) FILTER (WHERE aprovado_antigo AND percentual < 80)::int AS aprovadas_abaixo_de_80
    FROM atualizadas`);
  return divergentes[0] || {};
};

const importarProgresso = async (resumo, mapaAlunoId) => {
  const linhas = (await lerTudo("ma_progresso_aluno"))
    .map((p) => ({
      usuarioId: mapaAlunoId.get(int(p.aluno_id)) || int(p.aluno_id),
      cicloId: int(p.ciclo_id),
      mentoriaId: int(p.mentoria_id),
      tentativasUsadas: intOuZero(p.tentativas_usadas),
      melhorPercentual: num(p.percentual_melhor),
      aprovado: bool(p.aprovado),
      liberadoAdmin: bool(p.liberado_admin),
      passadoDireto: bool(p.passado_direto),
      // Tudo o que estava aberto lá continua aberto aqui.
      liberadoLegado: p.status && p.status !== "bloqueado",
      iniciadoEm: data(p.iniciado_em),
      concluidoEm: data(p.concluido_em),
      observacaoAdmin: texto(p.observacao_admin),
      origem: "legado",
    }))
    .filter((p) => p.usuarioId && p.cicloId);

  // O antigo tinha linhas duplicadas para o mesmo aluno×ciclo (ids misturados): fica a melhor.
  const melhores = new Map();
  for (const p of linhas) {
    const chave = `${p.usuarioId}:${p.cicloId}`;
    const atual = melhores.get(chave);
    if (!atual) { melhores.set(chave, p); continue; }
    atual.aprovado ||= p.aprovado;
    atual.liberadoAdmin ||= p.liberadoAdmin;
    atual.passadoDireto ||= p.passadoDireto;
    atual.liberadoLegado ||= p.liberadoLegado;
    atual.melhorPercentual = Math.max(atual.melhorPercentual, p.melhorPercentual);
    atual.tentativasUsadas = Math.max(atual.tentativasUsadas, p.tentativasUsadas);
  }
  // Não rebaixa o que a plataforma nova já registrou (aprovações feitas aqui)
  // e não toca no que a equipe decidiu no painel.
  const editados = new Set((await ProgressoCiclo.findAll({ where: { editadoPainel: true }, attributes: ["usuarioId", "cicloId"], raw: true })).map((p) => `${p.usuarioId}:${p.cicloId}`));
  const lista = [...melhores.values()].filter((p) => !editados.has(`${p.usuarioId}:${p.cicloId}`));
  const atuais = new Map((await ProgressoCiclo.findAll({ attributes: ["usuarioId", "cicloId", "aprovado", "melhorPercentual", "tentativasUsadas", "origem"], raw: true }))
    .map((p) => [`${p.usuarioId}:${p.cicloId}`, p]));
  for (const p of lista) {
    const atual = atuais.get(`${p.usuarioId}:${p.cicloId}`);
    if (!atual) continue;
    p.aprovado ||= atual.aprovado;
    p.melhorPercentual = Math.max(p.melhorPercentual, Number(atual.melhorPercentual));
    p.tentativasUsadas = Math.max(p.tentativasUsadas, atual.tentativasUsadas);
    if (atual.origem === "plataforma") p.origem = "plataforma";
  }
  await upsert(ProgressoCiclo, lista, { conflito: ["usuarioId", "cicloId"], excluirDoUpdate: ["id", "createdAt", "tentativasExtras"] });
  resumo.progresso = lista.length;
};

// ------------------------------------------------------------- videoaulas

const importarVideoaulas = async (resumo) => {
  const presto = new Map();
  await legado.lerTabela("presto_player_videos", async (lote) => {
    for (const v of lote) if (int(v.post_id)) presto.set(int(v.post_id), v);
  });
  const videoDe = (shortcode) => {
    const pid = prestoId(shortcode);
    const v = pid ? presto.get(pid) : null;
    return { pid, provedor: v?.type || "youtube", videoId: texto(v?.external_id) };
  };

  const recursos = [];
  const aulas = [];
  const vinculos = [];
  const materiaisDe = (lista) => (Array.isArray(lista) ? lista : []).filter((m) => m?.url).map((m) => ({ titulo: m.titulo || "Material", url: m.url }));

  await legado.lerPosts("ma_recurso_meta", async (lote) => {
    for (const p of lote) {
      const id = int(p.ID);
      const meta = p.meta || {};
      const ativo = p.post_status === "publish" && (meta._ma_recurso_status || "ativo") === "ativo";
      recursos.push({ id, titulo: p.post_title || "Videoaulas", tipo: "meta", status: ativo ? "ativo" : "inativo", materiais: materiaisDe(meta._ma_recurso_materiais), ordem: int(p.menu_order) || 0 });
      const lista = Array.isArray(meta._ma_recurso_vinculos) && meta._ma_recurso_vinculos.length
        ? meta._ma_recurso_vinculos
        : [{ mentoria_id: meta._ma_recurso_mentoria_id, meta_id: meta._ma_recurso_meta_id, disciplina_id: meta._ma_recurso_disciplina_id, conteudo_id: meta._ma_recurso_conteudo_id }];
      for (const v of lista) vinculos.push({ recursoId: id, mentoriaId: int(v.mentoria_id) || null, metaId: int(v.meta_id) || null, disciplinaId: int(v.disciplina_id) || null, conteudoId: int(v.conteudo_id) || null });
      (Array.isArray(meta._ma_recurso_aulas) ? meta._ma_recurso_aulas : []).forEach((a, i) => {
        const v = videoDe(a.shortcode);
        aulas.push({ id: id * 1000 + i + 1, recursoId: id, titulo: a.titulo || `Aula ${i + 1}`, descricao: texto(a.descricao), provedor: v.provedor, videoId: v.videoId, ordem: i + 1, legadoPrestoId: v.pid, status: v.videoId ? "ativo" : "sem_video" });
      });
    }
  });

  await legado.lerPosts("ma_aula_gravada", async (lote) => {
    for (const p of lote) {
      const id = int(p.ID);
      const meta = p.meta || {};
      const v = videoDe(meta._ma_ag_presto_shortcode);
      recursos.push({ id, titulo: p.post_title || "Aula gravada", tipo: "aula_gravada", duracao: texto(meta._ma_ag_duracao), status: p.post_status === "publish" ? "ativo" : "inativo", materiais: materiaisDe(meta._ma_ag_materiais), ordem: int(meta._ma_ag_ordem) || 0 });
      vinculos.push({ recursoId: id, mentoriaId: int(meta._ma_ag_mentoria_id) || null, metaId: null, disciplinaId: null, conteudoId: null });
      aulas.push({ id: id * 1000 + 1, recursoId: id, titulo: p.post_title || "Aula gravada", provedor: v.provedor, videoId: v.videoId, ordem: 1, legadoPrestoId: v.pid, materiais: materiaisDe(meta._ma_ag_materiais), status: v.videoId ? "ativo" : "sem_video" });
    }
  });

  await upsert(Recurso, await semEditados(Recurso, recursos), { excluirDoUpdate: ["id", "createdAt", "editadoPainel"] });
  await marcarRemovidos(Recurso, recursos.map((r) => r.id));
  await sequelize.transaction(async (transaction) => {
    await RecursoVinculo.destroy({ where: { recursoId: { [Op.lt]: INICIO_IDS_NOVOS } }, transaction });
    await RecursoVinculo.bulkCreate(vinculos, { transaction });
  });
  // Aulas alteradas no painel ficam como a equipe deixou.
  const editadas = new Set((await Aula.findAll({ where: { editadaPainel: true }, attributes: ["id"], raw: true })).map((a) => a.id));
  await upsert(Aula, aulas.filter((a) => !editadas.has(a.id)), { excluirDoUpdate: ["id", "createdAt", "duracaoSegundos", "editadaPainel"] });
  // Aulas antigas vão até ~id do post × 1000; as do painel começam em INICIO_IDS_AULAS_NOVAS.
  await Aula.update({ status: "removido_legado" }, { where: { id: { [Op.lt]: INICIO_IDS_AULAS_NOVAS, [Op.notIn]: aulas.map((a) => a.id).concat(0) }, editadaPainel: false, status: { [Op.ne]: "removido_legado" } } });
  resumo.videoaulas = { grupos: recursos.length, aulas: aulas.length, semVideo: aulas.filter((a) => !a.videoId).length };
};

const importarProgressoVideo = async (resumo, desde) => {
  let total = 0;
  await legado.lerTabela("ma_video_progress", async (lote) => {
    const melhores = new Map();
    for (const v of lote) {
      const usuarioId = int(v.user_id);
      const videoId = texto(v.youtube_id);
      if (!usuarioId || !videoId) continue;
      const linha = {
        usuarioId, videoId,
        segundosAssistidos: intOuZero(v.watched_seconds), posicaoSegundos: intOuZero(v.watched_seconds),
        duracaoSegundos: intOuZero(v.duration_seconds), percentual: Math.min(100, intOuZero(v.percent)), concluida: bool(v.completed),
        atualizadoEm: data(v.updated_at) || new Date(),
      };
      const k = `${usuarioId}:${videoId}`;
      const atual = melhores.get(k);
      if (!atual || linha.percentual > atual.percentual) melhores.set(k, linha);
    }
    const linhas = [...melhores.values()];
    // GREATEST: nunca diminui o progresso que o aluno já fez na plataforma nova.
    for (let i = 0; i < linhas.length; i += LOTE) {
      const parte = linhas.slice(i, i + LOTE);
      const valores = parte.map((_, j) => `($${j * 8 + 1}::int, $${j * 8 + 2}, $${j * 8 + 3}::int, $${j * 8 + 4}::int, $${j * 8 + 5}::int, $${j * 8 + 6}::int, $${j * 8 + 7}::bool, $${j * 8 + 8}::timestamptz, $${j * 8 + 8}::timestamptz)`).join(",");
      await sequelize.query(
        `INSERT INTO video_progresso (usuario_id, video_id, segundos_assistidos, posicao_segundos, duracao_segundos, percentual, concluida, created_at, updated_at)
         VALUES ${valores}
         ON CONFLICT (usuario_id, video_id) DO UPDATE SET
           segundos_assistidos = GREATEST(video_progresso.segundos_assistidos, EXCLUDED.segundos_assistidos),
           duracao_segundos = GREATEST(video_progresso.duracao_segundos, EXCLUDED.duracao_segundos),
           percentual = GREATEST(video_progresso.percentual, EXCLUDED.percentual),
           concluida = video_progresso.concluida OR EXCLUDED.concluida,
           updated_at = GREATEST(video_progresso.updated_at, EXCLUDED.updated_at)`,
        { bind: parte.flatMap((l) => [l.usuarioId, l.videoId, l.segundosAssistidos, l.posicaoSegundos, l.duracaoSegundos, l.percentual, l.concluida, l.atualizadoEm]) },
      );
    }
    total += linhas.length;
  }, { desde });
  resumo.progressoVideo = total;
};

// --------------------------------------------------------------- orquestração

let emExecucao = null;

export const sincronizacaoEmAndamento = () => Boolean(emExecucao);

export const sincronizar = ({ completo = false, origem = "manual" } = {}) => {
  if (emExecucao) return emExecucao;
  emExecucao = (async () => {
    const ultima = completo ? null : await SincronizacaoLegado.findOne({ where: { status: "concluida" }, order: [["inicio", "DESC"]] });
    // Margem de 15 min para cobrir relógios diferentes e transações longas lá.
    const desdeData = ultima ? new Date(ultima.inicio.getTime() - 15 * 60_000) : null;
    const desde = desdeData
      ? new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Fortaleza", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(desdeData)
      : undefined;

    const registro = await SincronizacaoLegado.create({ origem, inicio: new Date(), resumo: { modo: desde ? "incremental" : "completo", desde: desde || null } });
    const resumo = { modo: desde ? "incremental" : "completo", desde: desde || null };
    const midias = {};
    try {
      const { mapaAlunoId } = await importarUsuarios(resumo);
      await importarEstrutura(resumo, midias);
      await importarMatriculas(resumo, mapaAlunoId);
      await importarQuestoes(resumo, desde);
      await importarAvaliacoes(resumo, mapaAlunoId, desde);
      await importarProgresso(resumo, mapaAlunoId);
      await importarVideoaulas(resumo);
      await importarProgressoVideo(resumo, desde);
      await ajustarSequencias();
      await registro.update({ status: "concluida", fim: new Date(), resumo });
      return registro;
    } catch (erro) {
      await registro.update({ status: "falhou", fim: new Date(), resumo, erro: String(erro.stack || erro.message).slice(0, 4000) });
      throw erro;
    }
  })().finally(() => {
    emExecucao = null;
  });
  return emExecucao;
};
