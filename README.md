# 🎩 Butler Office — Escritório do Mordomo

Um escritório **local-first** para orquestrar vários agentes de código (Codex, Cursor, Claude Code, Nitro, Copilot…) num só lugar, com:

- **Pipes visuais** — pipelines de etapas (Planejar → … → Implantar) delegadas pelo Office Bus, com trilha visual, selo do harness por etapa e gate humano antes de implantar.
- **Conectores de harness plugáveis** — sem código (YAML, UI, API ou MCP; presets OpenCode/Hermes) ou um arquivo TS; capacidades exclusivas são roteadas sozinhas (ex.: `mobile_emulator` → **Nitro**) e cada conector traduz os hooks canônicos para o formato nativo.
- **Várias sessões do mesmo harness por projeto** — cada personagem é uma sessão com foco próprio (`Back`, `Incidente`, `Front`, `Obs`…).
- **Setup Inteligente** — detecta runners, varre seus repositórios e pré-preenche o segundo cérebro sem sobrescrever nada.
- **Office Bus MCP** (`POST /mcp`, JSON-RPC 2.0) — delegação, handoff, estado de projeto com lock otimista, propostas de skill e aprendizados.
- **Multi-agentes no mesmo projeto** — leitores compartilham o checkout; 2+ escritores ganham `git worktree` + branch próprios.
- **Segundo cérebro em Markdown** — compatível com `00-Indice`, `02-Projetos`, `04-Reflexoes`, `06-Setup`; setup **não destrutivo**.
- **Agentes, Skills, Hooks e Gates** gerenciáveis pela interface (persistidos como arquivos no seu segundo cérebro).
- **Interface pixel-art 16-bit** simples, em português.

![Escritório pixel-art](docs/screenshots/01-escritorio-pixel-art.png)

## Quickstart

```bash
npm install
npm run init-brain        # cria ./demo-brain com projetos de exemplo (não sobrescreve nada)
npm run dev               # http://127.0.0.1:4747
```

Produção local:

```bash
npm run build && npm start
```

### Usando o seu próprio segundo cérebro

Nada pessoal fica no repositório. Aponte para a sua pasta via `.env` **ou** `butler-office.config.yaml` (ambos no `.gitignore`):

```bash
cp butler-office.config.example.yaml butler-office.config.yaml   # edite brainDir
# ou
cp .env.example .env                                             # BRAIN_DIR=D:/Notas/segundo-cerebro
npm run init-brain -- --dir "D:/Notas/segundo-cerebro"        # só cria o que falta
```

O `init-brain` abre cada arquivo com a flag exclusiva `wx`: se já existe, é **mantido** e listado como "mantido". Seu índice, contrato e notas nunca são sobrescritos.

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `BRAIN_DIR` | `./demo-brain` | Pasta do segundo cérebro |
| `PORT` / `HOST` | `4747` / `127.0.0.1` | Endereço do servidor |
| `BUTLER_SIMULATE` | `0` | `1` força simulação de todos os harnesses |
| `BUTLER_SIM_DELAY_MS` | `45000` | Quanto tempo uma sessão simulada fica "trabalhando" |

## O que o setup cria (só se faltar)

```
00-Indice/README.md
02-Projetos/<projeto>.md
04-Reflexoes/APRENDIZADOS.md
06-Setup/CONTRATO.md
06-Setup/capabilities.yaml
06-Setup/agents/   mordomo, forge-backend, volt-mobile, aegis-devops
06-Setup/hooks/    session-start, post-tool-use-failure, pre-compact, stop-stale-note
06-Setup/gates/    worktree-isolation, human-approval-merge-deploy, human-review-mined-skills, secret-pii-filter
06-Setup/skills/   active/  drafts/  archived/
```

O estado em tempo de execução fica em `<brain>/.butler-office/` (`state.json` + logs de sessão por agente).

## Sessões, não singletons

Cada personagem sentado numa mesa é uma **sessão** (não um harness): a placa mostra o **foco** (`Back`, `Incidente`, `Front`, `Obs`, `API`…) e a **cor do uniforme + selo** (`NI`, `CX`, `CL`…) mostram qual harness está rodando. O mesmo harness pode ter várias sessões na mesma sala — a demo mostra **4 sessões Nitro em paralelo** no *Site Institucional*, cada uma com seu branch/worktree, status e log. Mais de 4 sessões numa sala viram um selo `+N` e todas aparecem no inspetor, que também cria uma nova sessão (foco + harness) com 1 clique.

## Mordomo criador

Pelo **Chat do Mordomo** ou pelo MCP (`create_agent`, `create_skill`, `create_hook`, `create_gate`):

```
criar skill Checar acessibilidade: rodar axe nas páginas      → skill em RASCUNHO (gate de revisão)
criar hook Rodar lint no stop para claude e cursor: npm run lint
criar gate Migrations que avisa: revisar migrations de banco
criar agente Sentinela com claude: revisar PRs
```

## Hooks canônicos → nativos por harness

Cada hook tem `harnesses: "all"` ou uma lista (`["claude","cursor"]`, `["nitro"]`). Cada conector traduz:

| Harness | Destino | Eventos nativos |
| --- | --- | --- |
| claude | `.claude/settings.json` | SessionStart, PostToolUse, PostToolUseFailure, PreCompact, Stop |
| cursor | `.cursor/hooks.json` | sessionStart, afterFileEdit (postToolUse), stop |
| codex, nitro, copilot | `.butler-office/hooks/<harness>.wrapper.json` | **wrapper Butler**: executados pelo Butler Office antes/depois da CLI |

Eventos sem equivalente nativo também caem no wrapper. A sincronização mescla com o que já existe: seus hooks são preservados e as entradas do Butler são marcadas e substituídas, sem duplicar.

```bash
npm run sync-hooks -- --dir ~/projetos/meu-app            # ou botão "Sincronizar hooks" / POST /api/hooks/sync
npm run sync-hooks -- --dir . --harness claude,cursor --dry-run
```

## Setup Inteligente

```bash
npm run setup -- --projects ~/projetos [--brain ~/segundo-cerebro] [--harness claude] [--no-ai]
```

1. Detecta os runners instalados (codex, cursor-agent, claude, nitro, copilot).
2. Varre a pasta de projetos: repositórios git, stack (Node/TS/Next, Java, Flutter, Python, Go…), branch atual, últimos 5 commits e mudanças pendentes, além das notas e logs que o segundo cérebro já tem.
3. Usa o harness escolhido (ou heurística, se nenhuma CLI estiver instalada) para resumir a atividade recente, **pré-preencher só as notas que faltam** em `02-Projetos/<repo>.md` ("Onde parou", commits, stack) e propor **skills em rascunho** e **agentes recomendados (desligados)** para revisão humana.

Também na interface (aba Projetos & Conectores → *Setup Inteligente*) e via `POST /api/setup/discover` / `POST /api/setup/bootstrap`.

## Arquitetura

```
src/
├── connectors/   HarnessConnector, ConnectorRegistry, codex/cursor/claude/nitro/copilot
├── server/       Express API, Office Bus, /mcp, stores com file-lock, coordenador de worktrees
├── setup/        init-brain não destrutivo + templates genéricos
├── shared/       tipos compartilhados (API ↔ UI)
└── web/          React + Vite, canvas pixel-art (imageSmoothingEnabled = false)
```

- **Office Bus** (`src/server/bus.ts`): aplica gates → roteia no registry → aloca worktree → registra sessão (lock otimista + file-lock) → dispara hooks → executa o harness.
- **Gates**: `parallel_writers` (worktree), `merge_deploy` (sessão fica *aguardando aprovação*), `skill_promotion` (skills nascem rascunho), `secret_pii` (bloqueia tokens/chaves/CPF). Modo **Bloqueia** ou **Avisa**.
- **Hooks**: `sessionStart`, `postToolUse`, `postToolUseFailure`, `preCompact`, `stop`, `handoff`.
- **Simulação**: se o binário do harness não estiver no PATH, a execução é simulada (log + comando que seria rodado), então dá pra testar roteamento e delegação em qualquer máquina.

### Office Bus MCP

```bash
curl -s http://127.0.0.1:4747/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"delegate_task","arguments":{"projectId":"app-delivery-demo","prompt":"smoke test no emulador","capabilities":["mobile_emulator"]}}}'
```

Ferramentas: `list_projects`, `get_project`, `update_project_status` (com `expectedVersion`), `delegate_task`, `handoff`, `list_connectors`, `list_agents`, `list_skills`, `propose_skill`, `create_agent`, `create_skill`, `create_hook`, `create_gate`, `sync_hooks`, `log_learning`.

## Pipes visuais (pipelines de desenvolvimento)

Um **Pipe** é uma sequência de etapas, e cada etapa roda num harness: `Planejar → Documentar → Codar → Testar → Revisar → Preparar implantação → Implantar`. Toda etapa é delegada pelo **Office Bus**, então valem roteamento por capacidade (`mobile_emulator` → **Nitro**), worktrees isolados e hooks, e cada etapa vira uma sessão de verdade na sala do projeto.

- **Templates** em `<brainDir>/06-Setup/pipes/*.json`. O setup cria dois (sem sobrescrever os seus): **Entrega Completa** (7 etapas) e **Hotfix / Incidente** (4 etapas). Na Entrega Completa, **Planejar** e **Implantar** têm gate humano.
- **Gate humano**: a etapa para em `waiting_approval` até você clicar em **✅ Aprovar e continuar**. **⏭ Avançar etapa** encerra a etapa atual e passa para a próxima.
- **UI**: a aba **Pipes** mostra a trilha visual (verde = concluída, âmbar pulsando = rodando, 🔒 = aguardando aprovação), o selo do harness em cada etapa (`CL`, `CR`, `CX`, `NI`, `CP`), o detalhe e o log ao clicar numa etapa, a barra **Disparar Pipe** e o construtor **+ Novo pipe**. No **Escritório**, a sala mostra uma faixa compacta do tipo `Pipe: Entrega Completa · 5/7 Revisar`.
- **Feedback humano e volta inteligente**:
  - O **Planejar** roda e espera você validar o plano (`approvalTiming: "after"`). O **Implantar** só roda com aprovação.
  - Ao aprovar, o comentário vira contexto da próxima etapa.
  - **Pedir ajuste / Voltar** envia o feedback e um destino: refazer a etapa ou voltar para qualquer etapa anterior. Sem destino, vale o `onRejectStageId` da etapa (Testar e Revisar → **Codar**) ou a etapa anterior.
  - As etapas depois do destino voltam para `pendente`, o feedback entra no prompt da nova sessão e tudo fica registrado em `run.history`.
  - Agentes também reprovam: `POST /api/pipe-runs/:id/stage-fail` ou o MCP `reject_pipe_stage` com `{ reason }`. Depois de `maxAutoLoops` voltas automáticas (padrão 3), o run pausa e mostra um aviso para você decidir.
- **API**: `GET/POST /api/pipes`, `DELETE /api/pipes/:id`, `GET/POST /api/pipe-runs` e `POST /api/pipe-runs/:id/{advance,approve,reject,stage-fail}` (`approve` aceita `{ comment }`; `reject` aceita `{ feedback, targetStageId }`).
- **MCP**: `create_pipe`, `start_pipe`, `approve_pipe_stage` (`comment`, ou `reject: true` + `feedback` + `targetStageId`), `reject_pipe_stage` (agentes), `advance_pipe` e `list_pipes`.
- **Chat**: `rodar pipe hotfix: erro 500 no login` · `criar pipe Release: Codar @codex, Revisar @claude, Publicar @copilot com gate`.

Os runs ficam em `<brainDir>/.butler-office/pipe-runs.json`. Etapas sem gate avançam sozinhas quando a sessão termina.

## Multi-agente no dia a dia

Tudo continua local (`127.0.0.1`), sem túnel. A interface também funciona em telas de celular.

- **🔔 Atenção (N)**: o botão fica no topo de todas as abas e abre uma gaveta com o que depende de você: gates de pipe, sessões paradas em gate de merge/deploy, avisos de loop automático e conflitos de arquivo. Cada item tem ações de 1 clique: **Aprovar**, **Enviar feedback / Voltar**, **Ver diff** e **Ir para a sala / pipe**. API: `GET /api/inbox`. MCP: `get_inbox`.
- **Worktrees com porta e `.env` próprios**: cada worktree paralelo recebe uma porta livre a partir de `:3001`. O checkout principal fica com a sua.
  - Se o `.env` do repo é ignorado pelo git, ele é copiado para o worktree com `PORT` trocada. Um `DATABASE_URL` local (postgres/mysql em localhost ou arquivo sqlite) ganha o sufixo `_wt_<id>`; um banco remoto não é tocado.
  - **🧹 Limpar worktrees encerrados** (`POST /api/worktrees/cleanup`) remove os diretórios de sessões encerradas e libera as portas. As branches ficam.
- **Conflitos, diff e comentários**:
  - `GET /api/projects/:id/conflicts` detecta arquivos mexidos por mais de uma sessão, via git real (ou arquivos de exemplo no demo). Salas e sessões mostram `⚠ Conflito em <arquivo>`.
  - **Ver diff** abre o diff colorido da sessão (`GET /api/sessions/:id/diff`). Clique numa linha e use **Comentar e mandar p/ agente** (`POST /api/sessions/:id/comment`, `{ file, line?, comment }`): o comentário entra no contexto da sessão.
  - MCP: `get_session_diff`, `comment_on_diff`.
- **Resumo de Uso e Modo Rápido**:
  - `GET /api/metrics` (MCP `get_metrics`) estima tempo e tokens por sessão, harness e pipe. A cota diária por harness vem de `BUTLER_DAILY_TOKENS` (padrão 250k).
  - O resumo avisa sobre o **imposto de token**: pipes que trocam muito de harness gastam recarregando contexto (ex.: "Imposto de token: 4 trocas de harness").
  - Na aba Pipes, **⚡ Modo Rápido (1 agente)** manda correções pequenas para uma única sessão (`POST /api/quick`). **🗺 Pipe Completo** fica para features maiores.

## Conectores sem código (OpenCode, Hermes, …)

Qualquer harness de CLI pluga **sem escrever código**. Ganha de graça: health check do CLI (Setup Inteligente), fallback de simulação, hooks via wrapper Butler (`.butler-office/hooks/<id>.wrapper.json`), roteamento por capacidade, sala no escritório (uniforme na cor + badge), `+ Sessão` e handoff.

- **UI**: Projetos & Conectores → **+ Adicionar conector (sem código)**, ou os presets 1-clique **⚡ OpenCode** / **⚡ Hermes**.
- **YAML** (`butler-office.config.yaml`):

```yaml
connectors:
  - { id: opencode, name: OpenCode, cliCommand: opencode, argsTemplate: ["run", "{{prompt}}"], capabilities: [code_edit, tests], color: "#0ea5e9", badge: OC }
  - { id: hermes, name: Hermes, cliCommand: hermes, argsTemplate: ["chat", "-q", "{{prompt}}"], capabilities: [research], exclusiveCapabilities: [deep_research], color: "#c026d3", badge: HM }
```

- **API**: `POST /api/connectors` com `{ "preset": "opencode" }` ou a definição completa; `DELETE /api/connectors/:id` (embutidos são protegidos).
- **MCP**: `register_connector` / `remove_connector`. **Chat**: "plugar opencode" ou "criar conector Aider cli aider capacidades refactor, tests".

Os criados pela UI/API/MCP/chat ficam em `<brainDir>/06-Setup/connectors/<id>.json` e são carregados no startup junto com os do YAML. Os args nunca passam por shell: cada item do `argsTemplate` vira um argumento.

## Plugando um novo harness (em código)

```ts
// src/connectors/aider.ts
import { CliHarnessConnector } from "./base.js";

export const createAiderConnector = (simulate?: boolean) =>
  new CliHarnessConnector({
    id: "aider",
    name: "Aider",
    cliCommand: "aider",
    capabilities: ["code_edit", "refactor"],
    exclusiveCapabilities: [],            // ex.: ["gpu_runner"] para roteamento exclusivo
    avatar: { body: "#14b8a6", hair: "#222", accent: "#fff", glyph: "🧩" },
    buildArgs: (t) => ["--message", t.prompt],
    simulate,
  });
```

Registre em `BUILTIN_CONNECTORS` (`src/connectors/index.ts`) ou em runtime com `registry.register(createAiderConnector())`. Qualquer classe que implemente `HarnessConnector` (`checkHealth()`, `runTask()`) funciona — não precisa ser CLI.

## Scripts

| Script | O que faz |
| --- | --- |
| `npm run dev` | Servidor + Vite com hot reload |
| `npm run build` | Typecheck + build da UI + build do servidor |
| `npm start` | Sobe o build em `127.0.0.1:4747` |
| `npm test` | Vitest (registry, Office Bus/MCP, init-brain, CRUD) |
| `npm run init-brain -- --dir <pasta>` | Setup não destrutivo do segundo cérebro |
| `npm run setup -- --projects <pasta>` | Setup Inteligente (runners, repos, notas, skills em rascunho) |
| `npm run sync-hooks -- --dir <pasta>` | Traduz hooks canônicos por harness |
| `npm run screenshots` | Prints com Chromium real (`CHROME_PATH`, `OUT_DIR`), falha se houver erro de console/rede |

## Telas

| Projetos & Conectores | Agentes & Skills | Hooks & Gates |
| --- | --- | --- |
| ![](docs/screenshots/02-projetos-conectores.png) | ![](docs/screenshots/03-agentes-skills.png) | ![](docs/screenshots/04-hooks-gates.png) |

| Conectores sem código | OpenCode no escritório |
|---|---|
| ![](docs/screenshots/05-conectores-declarativos.png) | ![](docs/screenshots/06-escritorio-opencode.png) |

| Pipes visuais | Escritório com pipe ativo |
|---|---|
| ![](docs/screenshots/07-pipes-visuais.png) | ![](docs/screenshots/08-escritorio-com-pipe.png) |

| Atenção + diff | Worktrees, uso e Modo Rápido |
|---|---|
| ![](docs/screenshots/09-inbox-atencao-e-diff.png) | ![](docs/screenshots/10-worktrees-metricas-modo-rapido.png) |

## Licença

MIT
