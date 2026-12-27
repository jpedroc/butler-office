# 🎩 Butler Office — Escritório do Mordomo

Um escritório **local-first** para orquestrar vários agentes de código (Codex, Cursor, Claude Code, Nitro, Copilot…) num só lugar, com:

- **Conectores de harness plugáveis** — cada harness é um arquivo; capacidades exclusivas são roteadas sozinhas (ex.: `mobile_emulator` → **Nitro**).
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

Ferramentas: `list_projects`, `get_project`, `update_project_status` (com `expectedVersion`), `delegate_task`, `handoff`, `list_connectors`, `list_agents`, `list_skills`, `propose_skill`, `log_learning`.

## Plugando um novo harness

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
| `npm run screenshots` | Prints com Chromium real (`CHROME_PATH`, `OUT_DIR`), falha se houver erro de console/rede |

## Telas

| Projetos & Conectores | Agentes & Skills | Hooks & Gates |
| --- | --- | --- |
| ![](docs/screenshots/02-projetos-conectores.png) | ![](docs/screenshots/03-agentes-skills.png) | ![](docs/screenshots/04-hooks-gates.png) |

## Licença

MIT
