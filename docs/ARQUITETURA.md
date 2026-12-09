# Mentoria Aprova — arquitetura da nova plataforma

## 1. Diagnóstico do sistema atual (cursos.mentoriaaprova.com.br)

| Item | Situação encontrada |
|---|---|
| Base | WordPress (PHP 8.2) na Hostinger, tema Hello Elementor, páginas montadas no Elementor |
| Regras de negócio | ~6 MB de PHP em 61 snippets do WPCode (50 ativos), muitos sendo versões sobrepostas da mesma função (v42, v101, v611…) |
| Dados | ~40 tabelas próprias `wp_ma_*` no MySQL, sem chaves estrangeiras; 7 post types `ma_*` |
| Vídeo | YouTube não listado, embutido pelo Presto Player (sem DRM) |
| WhatsApp | Evolution API (conversas, logs, fila de envios automáticos de risco/evasão) |
| Pagamentos | Não existem: matrícula é manual, com dados comerciais num "CRM" de campos livres |
| IA | Não existe |

Volume em 09/12/2026: 161 usuários, 23 mentorias, 88 metas, 918 etapas (ciclos), 302 conteúdos,
37.563 questões, 2.939 avaliações com 98 mil questões sorteadas e 67 mil respostas, 301 matrículas,
110 videoaulas, 25 mil mensagens de WhatsApp.

### Funcionalidades mapeadas (preservadas)
Carreiras → mentorias → metas → disciplinas da meta → conteúdos; etapas de **conteúdo**, **revisão**
(metas pares) e **estudo reverso**; avaliações sorteadas do banco de questões priorizando a banca da
mentoria e questões inéditas; aprovação com 80%; liberação manual, "passar direto" e tentativa extra pela
equipe; videoaulas por meta/disciplina e aulas gravadas com materiais em PDF; progresso de vídeo;
painéis de alunos em risco, evasão, novos alunos, atividade, gargalos de conteúdo (limite de Wilson),
ranking; importador de questões (JSON TEC/QConcursos) com pendências; histórico migrado de plataforma
anterior; comentários e reporte de erro em questões; CRM comercial; WhatsApp automático.

### Principais problemas (resumo)
- **Lentidão:** o painel administrativo gera uma página de **97 MB** — todas as 18 telas são montadas no
  servidor a cada acesso e a tela "Tentativas" sozinha tem 17.199 formulários escondidos (83 MB). Há
  consultas repetidas por aluno (N+1), `SHOW TABLES`/`dbDelta` a cada requisição e sorteio com `ORDER BY RAND()`.
  A página inicial pública leva ~8 s.
- **Regras inconsistentes:** três versões concorrentes do motor de progressão; o limite de tentativas não é
  aplicado; regras fixas no código (80%, 3 tentativas, IDs de mentorias específicas).
- **Identidade misturada:** o aluno ora é identificado pelo `wp_users.ID`, ora pelo `ma_alunos.id`.
- **Segurança:** problemas de autorização e de integridade de notas no fluxo de avaliação e numa página
  pública de cadastro. O detalhamento foi entregue em separado ao responsável (não fica neste repositório
  público enquanto o sistema antigo estiver no ar).
- **Progresso de vídeo posicional:** reordenar aulas embaralhava o progresso de todos.

Verificação de integridade feita na importação: as notas das 2.094 avaliações antigas verificáveis foram
recalculadas pelo gabarito; 1.964 batem exatamente, 130 têm diferenças pequenas nos dois sentidos
(compatíveis com gabaritos corrigidos depois) e 5 aprovações ficam abaixo de 80% no recálculo. A nota original
continua guardada (`avaliacoes.percentual_original`).

## 2. Nova arquitetura

```
 Aluno / Equipe ──► Frontend (React + Vite + Tailwind, Vercel, CDN)
                         │ HTTPS / JSON (JWT)
                         ▼
                 API (Node + Express, Render) ──► PostgreSQL (Render)
                   │        │          │
                   │        │          └─► Mercado Pago (assinaturas, webhooks)
                   │        └─► YouTube hoje · provedor com DRM depois
                   └─► Sistema antigo (WordPress) — leitura via /wp-json/ma-export/v1 (sincronização)
```

- **Monólito modular** em camadas: `routes` (HTTP, validação de entrada, permissão) → `services` (regras) →
  `models` (Sequelize). Nenhuma regra de negócio na rota ou no componente.
- **Regras administráveis:** tabela `configuracoes` com grupos validados (`progressao`, `gamificacao`,
  `cobranca`, `plataforma`) + `mentorias.regras` (sobrepõe o global por mentoria). Nada de 80%/3 tentativas no código.
- **Integrações desacopladas:** cada provedor é um módulo com interface própria (`services/pagamentos/mercadoPago.js`,
  `services/legado/cliente.js`); trocar de fornecedor não mexe nas regras.

### Pastas
```
backend/src
  config/env.js            variáveis de ambiente (único ponto de leitura)
  database/                conexão, migração (sync alter + sequências)
  models/                  usuario, pedagogico, avaliacao, financeiro, sistema (+ associações)
  middlewares/             auth (JWT + RBAC), limite (rate limit)
  services/
    progressaoService      motor de desbloqueio (único)
    avaliacaoService       sorteio, respostas, correção no servidor
    gamificacaoService     XP, sequência, nível, conquistas, ranking
    alunoService           painel, videoaulas, progresso de vídeo, desempenho
    adminService           indicadores, risco/evasão, gargalos, gestão de alunos
    financeiroService      planos, cupons, assinaturas, webhook
    pagamentos/mercadoPago adaptador do provedor
    legado/                cliente da exportação + importador/sincronizador
    configuracaoService, authService, auditoriaService
  routes/                  auth, aluno, admin, webhooks
frontend/src
  api/ hooks/ contexts/    cliente HTTP, useApi, sessão
  components/ui            design system (botões, cartões, campos, modal, progresso, avisos…)
  components/layout        layouts aluno (menu inferior no celular) e equipe
  pages/publico|aluno|admin   uma tela = um pacote carregado sob demanda
```

### Modelo de dados (PostgreSQL)
- **Identidade:** `usuarios` (aluno e equipe; papel ADMIN/GESTOR/PROFESSOR/ATENDENTE/ALUNO), `observacoes_aluno`, `notificacoes`.
- **Pedagógico:** `carreiras`, `mentorias` (+`regras`), `disciplinas`, `conteudos`, `disciplina_conteudos`, `metas`,
  `meta_disciplinas`, `meta_disciplina_conteudos`, `ciclos` (etapas), `ciclo_conteudos`, `matriculas`, `progresso_ciclos`.
- **Conteúdo em vídeo:** `recursos` (grupo de aulas), `recurso_vinculos`, `aulas`, `video_progresso` (por vídeo, não por posição), `anotacoes_aula`.
- **Avaliação:** `bancas`, `orgaos`, `questoes` (gabarito fora do escopo padrão), `avaliacoes`, `avaliacao_questoes`, `questao_reportes`.
- **Financeiro:** `planos`, `cupons`, `assinaturas`, `pagamentos`, `webhook_eventos` (único por evento → idempotência).
- **Sistema:** `configuracoes`, `logs_auditoria`, `sincronizacoes_legado`, `xp_eventos` (único por referência), `conquistas_usuario`.

IDs do sistema antigo são preservados (< 10.000.000); o que nasce na plataforma nova começa em 10.000.000,
então os dois sistemas podem conviver durante a transição sem colisão.

## 3. Regras de progressão (configuráveis)
1. Cada disciplina avança meta a meta; a primeira meta em que ela aparece já abre.
2. Dentro da meta, as etapas da disciplina abrem juntas.
3. A próxima meta da disciplina abre quando `percentualConclusaoMeta` (padrão **80%**, regra do briefing) das
   etapas da meta atual estão aprovadas; cada etapa é aprovada com nota ≥ `percentualMinimoAvaliacao` (padrão 80%).
4. Liberação manual, "passar direto" e o que já estava aberto no sistema antigo sempre valem.
5. Opcional: limite e intervalo entre tentativas, cronômetro, exigir videoaulas antes da prova, progressão livre.

## 4. Segurança
JWT com versão de sessão (bloquear aluno ou trocar senha derruba sessões), bcrypt (custo 12), migração
transparente do hash do WordPress no primeiro login, bloqueio após 5 senhas erradas, rate limit por rota,
RBAC por permissão, validação no servidor, SQL parametrizado, gabarito nunca enviado antes da entrega,
nota calculada no servidor, checagem de dono e de matrícula em toda leitura, HTML de questões sanitizado
no navegador, credenciais de integração cifradas (AES-256-GCM), auditoria sem dados sensíveis, Helmet e CORS restrito.
LGPD: CPF mascarado para o aluno e fora de logs, ranking com nome abreviado por padrão, registro de ciência.

## 5. Pagamentos (Mercado Pago)
Assinatura recorrente (`preapproval`). O acesso só muda quando o estado consultado **na API do Mercado Pago**
muda (via webhook validado por HMAC `x-signature`, com janela anti-replay e registro único por evento).
O retorno do navegador nunca libera acesso. Cancelamento mantém o acesso até o fim do período pago.
**Para ativar:** Access Token de produção + assinatura secreta do webhook (Configurações › Financeiro) e cadastrar
a URL `https://<api>/api/webhooks/mercadopago` no painel do Mercado Pago (eventos: assinaturas e pagamentos).
Limitação do Mercado Pago: assinatura recorrente é só com cartão; Pix/boleto recorrente exigiriam outro provedor.

## 6. Vídeo e DRM
Decisão atual: manter os vídeos no YouTube, com marca d'água dinâmica (e-mail mascarado + id) e controle de acesso
por matrícula. **Isso não é DRM.** Para Widevine/FairPlay é preciso migrar os vídeos para um provedor com DRM
(Panda Video ou Bunny Stream + MediaCage); o campo `aulas.provedor` já prevê a troca.

## 7. Plano por fases
| Fase | Status |
|---|---|
| 1 Auditoria | concluída |
| 2 Arquitetura, modelo, migração | concluída (importação completa + sincronização incremental) |
| 3 Design system | concluído (marca azul-marinho + dourado do logo) |
| 4 Núcleo: auth, RBAC, alunos, trilha, avaliações, videoaulas | concluído e testado de ponta a ponta |
| 5 Financeiro | implementado; ativação depende das credenciais do Mercado Pago |
| 6 IA (acompanhamento, suporte, comercial) | próxima — ver seção 8 |
| 7 DRM | depende da escolha do provedor de vídeo |
| 8 Gamificação | base pronta (XP, sequência, meta diária, níveis, medalhas, ranking); faltam desafios semanais |
| 9 Testes e otimização | testes de regras puras + roteiro manual; faltam testes E2E automatizados |
| 10 Implantação | Render + Vercel; virada final quando a edição de conteúdo migrar para cá |

## 8. IA (próxima fase, prioridade do briefing)
- **Acompanhamento e incentivo personalizado:** os sinais já existem (risco, evasão, pontos fracos, sequência, meta diária).
  A IA redige mensagens personalizadas e lembretes; envio pelo WhatsApp (Evolution) e notificações da plataforma.
- **Suporte humanizado** e **comercial (lead → venda)**: integrar a Mentoria Aprova como empresa no `ia-central`
  (agentes João/Clara já em produção), com ferramentas que chamam esta API (planos, link de assinatura, situação do aluno).
- **Educacional:** explicação de questões a partir do comentário oficial, plano de estudos com base nos pontos fracos,
  simulados montados do banco de questões.
Regra: a IA nunca altera pagamento, assinatura ou dado sensível sem aprovação humana.

## 9. Riscos e mitigação
| Risco | Mitigação |
|---|---|
| Edição de estrutura nos dois sistemas | Até a virada, metas/etapas/questões são editadas só no antigo; aqui ficam as regras (campos que a sincronização não toca) |
| Aluno perder acesso na migração | `respeitarLiberacoesLegado`; senha do WordPress aceita no 1º login |
| Snippet de exportação exposto | Chave de 64 caracteres por cabeçalho, só o SHA-256 no WordPress, HTTPS, somente leitura; desativável no WPCode |
| Notas antigas inconsistentes | Recalculadas pelo gabarito, original preservada, divergências visíveis na ficha do aluno |
| Webhook falso/duplicado | HMAC + janela de tempo + evento único + consulta ao provedor antes de agir |
| Instância única (rate limit em memória) | Trocar por Redis ao escalar horizontalmente |
