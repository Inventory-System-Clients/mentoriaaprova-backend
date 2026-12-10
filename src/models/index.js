import { Usuario, ObservacaoAluno, Notificacao } from "./usuario.js";
import {
  Carreira, Mentoria, Disciplina, Conteudo, DisciplinaConteudo, Meta, MetaDisciplina, MetaDisciplinaConteudo,
  Ciclo, CicloConteudo, Matricula, ProgressoCiclo, Recurso, RecursoVinculo, Aula, VideoProgresso, AnotacaoAula, AulaAoVivo, Duvida,
} from "./pedagogico.js";
import { Banca, Orgao, Questao, Avaliacao, AvaliacaoQuestao, QuestaoReporte } from "./avaliacao.js";
import { Configuracao, LogAuditoria, SincronizacaoLegado, XpEvento, ConquistaUsuario, VisitaDia, MensagemWhatsapp } from "./sistema.js";
import { Plano, Cupom, Assinatura, Pagamento, WebhookEvento, Cobranca } from "./financeiro.js";

// Sem FOREIGN KEY no banco (constraints: false): os dados chegam do sistema
// antigo, que não tinha integridade referencial, e a sincronização não pode
// travar por um órfão. A integridade é garantida nos services.
const sem = { constraints: false };

Carreira.hasMany(Mentoria, { foreignKey: "carreiraId", ...sem });
Mentoria.belongsTo(Carreira, { foreignKey: "carreiraId", ...sem });
Mentoria.belongsTo(Usuario, { as: "professor", foreignKey: "professorId", ...sem });

Mentoria.hasMany(Meta, { foreignKey: "mentoriaId", ...sem });
Meta.belongsTo(Mentoria, { foreignKey: "mentoriaId", ...sem });
Meta.hasMany(MetaDisciplina, { foreignKey: "metaId", ...sem });
MetaDisciplina.belongsTo(Meta, { foreignKey: "metaId", ...sem });
MetaDisciplina.belongsTo(Disciplina, { foreignKey: "disciplinaId", ...sem });
MetaDisciplina.hasMany(MetaDisciplinaConteudo, { foreignKey: "metaDisciplinaId", ...sem });
MetaDisciplinaConteudo.belongsTo(Conteudo, { foreignKey: "conteudoId", ...sem });

Disciplina.hasMany(DisciplinaConteudo, { foreignKey: "disciplinaId", ...sem });
DisciplinaConteudo.belongsTo(Conteudo, { foreignKey: "conteudoId", ...sem });
Conteudo.belongsTo(Disciplina, { as: "disciplinaPrincipal", foreignKey: "disciplinaPrincipalId", ...sem });

Mentoria.hasMany(Ciclo, { foreignKey: "mentoriaId", ...sem });
Ciclo.belongsTo(Mentoria, { foreignKey: "mentoriaId", ...sem });
Ciclo.belongsTo(Meta, { foreignKey: "metaId", ...sem });
Ciclo.belongsTo(Disciplina, { foreignKey: "disciplinaId", ...sem });
Ciclo.belongsTo(Conteudo, { foreignKey: "conteudoId", ...sem });
Ciclo.hasMany(CicloConteudo, { foreignKey: "cicloId", ...sem });

Usuario.hasMany(Matricula, { foreignKey: "usuarioId", ...sem });
Matricula.belongsTo(Usuario, { foreignKey: "usuarioId", ...sem });
Matricula.belongsTo(Mentoria, { foreignKey: "mentoriaId", ...sem });
Mentoria.hasMany(Matricula, { foreignKey: "mentoriaId", ...sem });

ProgressoCiclo.belongsTo(Ciclo, { foreignKey: "cicloId", ...sem });
ProgressoCiclo.belongsTo(Usuario, { foreignKey: "usuarioId", ...sem });

Recurso.hasMany(Aula, { foreignKey: "recursoId", ...sem });
Aula.belongsTo(Recurso, { foreignKey: "recursoId", ...sem });
Recurso.hasMany(RecursoVinculo, { foreignKey: "recursoId", as: "vinculos", ...sem });
Mentoria.hasMany(AulaAoVivo, { foreignKey: "mentoriaId", ...sem });
Duvida.belongsTo(Usuario, { foreignKey: "usuarioId", ...sem });
Duvida.belongsTo(Usuario, { as: "respondente", foreignKey: "respondidaPor", ...sem });
Duvida.belongsTo(Aula, { foreignKey: "aulaId", ...sem });
Duvida.belongsTo(Mentoria, { foreignKey: "mentoriaId", ...sem });
MensagemWhatsapp.belongsTo(Usuario, { foreignKey: "usuarioId", ...sem });

Questao.belongsTo(Conteudo, { foreignKey: "conteudoId", ...sem });
Questao.belongsTo(Disciplina, { foreignKey: "disciplinaId", ...sem });
Avaliacao.belongsTo(Usuario, { foreignKey: "usuarioId", ...sem });
Avaliacao.belongsTo(Ciclo, { foreignKey: "cicloId", ...sem });
Avaliacao.belongsTo(Mentoria, { foreignKey: "mentoriaId", ...sem });
Avaliacao.hasMany(AvaliacaoQuestao, { foreignKey: "avaliacaoId", as: "itens", ...sem });
AvaliacaoQuestao.belongsTo(Questao, { foreignKey: "questaoId", ...sem });
AvaliacaoQuestao.belongsTo(Avaliacao, { foreignKey: "avaliacaoId", ...sem });

Usuario.hasMany(ObservacaoAluno, { foreignKey: "usuarioId", as: "observacoes", ...sem });
ObservacaoAluno.belongsTo(Usuario, { foreignKey: "autorId", as: "autor", ...sem });
LogAuditoria.belongsTo(Usuario, { foreignKey: "usuarioId", ...sem });

Assinatura.belongsTo(Plano, { foreignKey: "planoId", ...sem });
Assinatura.belongsTo(Usuario, { foreignKey: "usuarioId", ...sem });
Usuario.hasMany(Assinatura, { foreignKey: "usuarioId", ...sem });
Pagamento.belongsTo(Assinatura, { foreignKey: "assinaturaId", ...sem });
Assinatura.hasMany(Cobranca, { foreignKey: "assinaturaId", ...sem });
Cobranca.belongsTo(Assinatura, { foreignKey: "assinaturaId", ...sem });
Cobranca.belongsTo(Usuario, { foreignKey: "usuarioId", ...sem });
Pagamento.belongsTo(Usuario, { foreignKey: "usuarioId", ...sem });

export {
  Usuario, ObservacaoAluno, Notificacao,
  Carreira, Mentoria, Disciplina, Conteudo, DisciplinaConteudo, Meta, MetaDisciplina, MetaDisciplinaConteudo,
  Ciclo, CicloConteudo, Matricula, ProgressoCiclo, Recurso, RecursoVinculo, Aula, VideoProgresso, AnotacaoAula, AulaAoVivo, Duvida,
  Banca, Orgao, Questao, Avaliacao, AvaliacaoQuestao, QuestaoReporte,
  Configuracao, LogAuditoria, SincronizacaoLegado, XpEvento, ConquistaUsuario, VisitaDia, MensagemWhatsapp,
  Plano, Cupom, Assinatura, Pagamento, WebhookEvento, Cobranca,
};
