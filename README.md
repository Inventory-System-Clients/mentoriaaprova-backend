# Mentoria Aprova — API

API da nova plataforma da Mentoria Aprova (preparação para concursos): alunos, mentorias, metas, etapas,
avaliações com correção no servidor, progressão configurável, videoaulas, gamificação, assinaturas
(Mercado Pago) e sincronização com o sistema antigo. Arquitetura e decisões: [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Rodar localmente
```bash
cp .env.example .env      # preencha
npm install
npm run migrate           # cria/ajusta as tabelas e o admin inicial (ADMIN_EMAIL/ADMIN_PASSWORD)
npm run import:legado -- --completo   # traz tudo do sistema antigo (precisa de LEGADO_EXPORT_KEY)
npm run dev               # http://localhost:3333/health
npm test
```

## Variáveis de ambiente
| Variável | Obrigatória | Para quê |
|---|---|---|
| `DATABASE_URL` | produção | PostgreSQL (Render) |
| `JWT_SECRET` | sim | assinatura das sessões (48+ bytes aleatórios) |
| `COFRE_CHAVE` | sim | 32 bytes em base64; cifra credenciais de integrações no banco |
| `FRONTEND_URL` | sim | origem(ns) permitida(s) no CORS, separadas por vírgula |
| `PUBLIC_API_URL` | sim | URL pública da API (mostrada para cadastrar o webhook) |
| `LEGADO_URL`, `LEGADO_EXPORT_KEY` | para sincronizar | sistema antigo e a chave do snippet "MA Export" |
| `LEGADO_SYNC_MINUTOS` | não | intervalo da sincronização automática (padrão 30; 0 desliga) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | 1º deploy | cria o administrador inicial se não houver nenhum |
| `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET` | não | alternativa ao cadastro pelo painel (Financeiro › Integração) |
| `TZ` | não | padrão `America/Fortaleza` |

## Integração com o sistema antigo
O WordPress recebeu o snippet **"MA Export (somente leitura)"** (WPCode), que expõe
`/wp-json/ma-export/v1/{tabelas,tabela/:nome,usuarios,posts/:tipo,midias}` apenas com o cabeçalho
`X-MA-Export-Key`. O código está em [docs/integracao-wordpress](docs/integracao-wordpress). Nada é gravado no sistema antigo.

## Deploy (Render)
`render.yaml` cria o serviço web e o banco. Depois do primeiro deploy, rode `npm run import:legado -- --completo`
no Shell do Render (ou use "Sistema antigo › Reler tudo" no painel).
