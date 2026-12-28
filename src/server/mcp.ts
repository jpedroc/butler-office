import type { Request, Response } from "express";
import type { OfficeBus } from "./bus.js";
import { CONNECTOR_PRESETS } from "../connectors/custom.js";
import type { CreatePipeInput } from "./pipes.js";
import { HOOK_EVENTS, type GateTrigger, type HookEvent, type WorkfrontBoard } from "../shared/types.js";
import { UnsafeCommandError } from "./security.js";
import type { SessionDiscovery, WorkfrontStore } from "./workfronts.js";
import type { ButlerService } from "./butler.js";

/** Real-office services exposed to agents (read-only views + conversation). */
export interface McpExtras {
  workfronts: WorkfrontStore;
  discovery: SessionDiscovery;
  board: () => Promise<WorkfrontBoard>;
  butler: ButlerService;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

type ToolHandler = (args: Record<string, unknown>) => Promise<unknown>;

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: ToolHandler;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const strArr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);

export function buildTools(bus: OfficeBus, extras?: McpExtras): ToolDef[] {
  const obj = (props: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties: props, required });
  const s = { type: "string" };
  const real: ToolDef[] = extras
    ? [
        { name: "list_workfronts", description: "Frentes de trabalho com sessões agrupadas (existentes + Butler) e o balde Sem vínculo. Somente leitura.", inputSchema: obj({}), handler: async () => extras.board() },
        { name: "list_discovered_sessions", description: "Sessões descobertas (origin existing/butler, última atividade observada). Somente leitura.", inputSchema: obj({}), handler: async () => (await extras.discovery.all()).sessions },
        { name: "discovery_report", description: "O que cada harness suporta de verdade: supported, resume_only ou blocked.", inputSchema: obj({}), handler: async () => (await extras.discovery.scan()).reports },
        { name: "ask_butler", description: "Pergunta ao Mordomo em modo conversa (somente leitura: nunca delega nem retoma).", inputSchema: obj({ message: s }, ["message"]), handler: async (a) => extras.butler.chat(str(a.message) ?? "") },
      ]
    : [];
  return [
    ...real,
    { name: "list_projects", description: "Lista projetos, versão de estado e sessões ativas.", inputSchema: obj({}), handler: async () => bus.projects.list() },
    { name: "get_project", description: "Estado de um projeto.", inputSchema: obj({ projectId: s }, ["projectId"]), handler: async (a) => bus.projects.get(str(a.projectId) ?? "") },
    {
      name: "update_project_status",
      description: "Atualiza o status do projeto com lock otimista (expectedVersion).",
      inputSchema: obj({ projectId: s, expectedVersion: { type: "number" }, status: s }, ["projectId", "expectedVersion", "status"]),
      handler: async (a) => bus.projects.update(str(a.projectId) ?? "", Number(a.expectedVersion), () => ({ status: str(a.status) ?? "idle" })),
    },
    {
      name: "delegate_task",
      description: "Delega uma tarefa. Capacidades exclusivas (ex.: mobile_emulator) vão direto ao dono (nitro).",
      inputSchema: obj({ projectId: s, prompt: s, capabilities: { type: "array", items: s }, harness: s, agentId: s, focus: s }, ["projectId", "prompt"]),
      handler: async (a) => {
        const r = await bus.delegate({ projectId: str(a.projectId) ?? "", prompt: str(a.prompt) ?? "", capabilities: strArr(a.capabilities), harness: str(a.harness), agentId: str(a.agentId), focus: str(a.focus) });
        return { session: r.session, route: r.route };
      },
    },
    {
      name: "handoff",
      description: "Passa uma sessão para outro harness mantendo branch/worktree.",
      inputSchema: obj({ sessionId: s, toHarness: s, note: s }, ["sessionId", "toHarness"]),
      handler: async (a) => {
        const r = await bus.handoff({ sessionId: str(a.sessionId) ?? "", toHarness: str(a.toHarness) ?? "", note: str(a.note) });
        return { session: r.session, route: r.route };
      },
    },
    {
      name: "list_connectors",
      description: "Lista conectores de harness plugados.",
      inputSchema: obj({}),
      handler: async () => bus.registry.list().map((c) => bus.registry.info(c.id)),
    },
    { name: "list_agents", description: "Lista agentes configurados.", inputSchema: obj({}), handler: async () => bus.agents.list() },
    { name: "list_skills", description: "Lista skills (ativas, rascunhos, arquivadas).", inputSchema: obj({}), handler: async () => bus.skills.list() },
    {
      name: "create_agent",
      description: "Mordomo cria um agente (harness e capacidades inferidos se omitidos).",
      inputSchema: obj({ name: s, role: s, harness: s, capabilities: { type: "array", items: s }, description: s }, ["name"]),
      handler: async (a) => bus.createAgent({ name: str(a.name) ?? "", role: str(a.role), harness: str(a.harness), capabilities: strArr(a.capabilities), description: str(a.description) }),
    },
    {
      name: "create_skill",
      description: "Mordomo cria uma skill. SEMPRE nasce como rascunho (gate de revisão humana).",
      inputSchema: obj({ name: s, description: s, body: s }, ["name"]),
      handler: async (a) => bus.createSkill({ name: str(a.name) ?? "", description: str(a.description), body: str(a.body), source: "mcp" }),
    },
    {
      name: "propose_skill",
      description: "Alias de create_skill (skill minerada → rascunho).",
      inputSchema: obj({ name: s, description: s, body: s }, ["name"]),
      handler: async (a) => bus.createSkill({ name: str(a.name) ?? "", description: str(a.description), body: str(a.body), source: "mcp" }),
    },
    {
      name: "create_hook",
      description: "Mordomo cria um hook canônico. harnesses: 'all' ou lista (ex.: ['claude','cursor']).",
      inputSchema: obj({ name: s, event: { type: "string", enum: HOOK_EVENTS }, action: s, command: s, harnesses: { oneOf: [{ type: "string", enum: ["all"] }, { type: "array", items: s }] } }, ["name"]),
      handler: async (a) =>
        bus.createHook({
          name: str(a.name) ?? "",
          event: str(a.event) as HookEvent | undefined,
          action: str(a.action),
          command: str(a.command),
          harnesses: a.harnesses === undefined || a.harnesses === "all" ? "all" : strArr(a.harnesses) ?? [],
        }),
    },
    {
      name: "create_gate",
      description: "Mordomo cria um gate (mode block|warn).",
      inputSchema: obj({ name: s, mode: { type: "string", enum: ["block", "warn"] }, trigger: s, description: s }, ["name"]),
      handler: async (a) =>
        bus.createGate({ name: str(a.name) ?? "", mode: str(a.mode) as "block" | "warn" | undefined, trigger: str(a.trigger) as GateTrigger | undefined, description: str(a.description) }),
    },
    {
      name: "register_connector",
      description:
        "Pluga um harness de CLI sem código (ex.: OpenCode, Hermes). Use preset 'opencode'|'hermes' ou informe name, cliCommand, argsTemplate (com {{prompt}}), capabilities, exclusiveCapabilities, color, badge.",
      inputSchema: obj({
        preset: { type: "string", enum: CONNECTOR_PRESETS.map((p) => p.id) },
        id: s,
        name: s,
        cliCommand: s,
        argsTemplate: { type: "array", items: s },
        capabilities: { type: "array", items: s },
        exclusiveCapabilities: { type: "array", items: s },
        color: s,
        badge: s,
        enabled: { type: "boolean" },
      }),
      handler: async (a) => {
        const preset = CONNECTOR_PRESETS.find((p) => p.id === str(a.preset));
        const { preset: _p, ...rest } = a;
        return bus.registerConnector(preset ? { ...preset, ...rest } : rest);
      },
    },
    {
      name: "remove_connector",
      description: "Remove um conector declarativo (embutidos são protegidos).",
      inputSchema: obj({ id: s }, ["id"]),
      handler: async (a) => {
        await bus.removeConnector(str(a.id) ?? "");
        return { removed: str(a.id) };
      },
    },
    {
      name: "get_inbox",
      description: "Tudo que espera decisão humana: gates de pipe, sessões aguardando aprovação, limite de voltas e conflitos de arquivo.",
      inputSchema: obj({}),
      handler: async () => bus.insights.inbox(),
    },
    {
      name: "get_session_diff",
      description: "Diff estruturado de uma sessão (git real no repo local; exemplo no modo demo).",
      inputSchema: obj({ sessionId: s }, ["sessionId"]),
      handler: async (a) => bus.insights.diff(str(a.sessionId) ?? ""),
    },
    {
      name: "comment_on_diff",
      description: "Manda um comentário de review (arquivo/linha) de volta para o agente da sessão.",
      inputSchema: obj({ sessionId: s, file: s, line: { type: "number" }, comment: s }, ["sessionId", "comment"]),
      handler: async (a) => bus.comment(str(a.sessionId) ?? "", { file: str(a.file), line: typeof a.line === "number" ? a.line : undefined, comment: str(a.comment) }),
    },
    {
      name: "get_metrics",
      description: "Uso estimado: tokens/tempo por sessão, harness e pipe, com aviso de imposto de token por trocas de harness.",
      inputSchema: obj({}),
      handler: async () => bus.insights.metrics(),
    },
    {
      name: "list_pipes",
      description: "Lista templates de pipe (etapas, harness, gates) e os pipe runs (opcionalmente de um projeto).",
      inputSchema: obj({ projectId: s }),
      handler: async (a) => ({ templates: await bus.pipes.list(), runs: await bus.pipes.runs({ projectId: str(a.projectId) }) }),
    },
    {
      name: "create_pipe",
      description: "Cria um template de pipe. stages: [{ name, harness ('auto' ou id do conector), capability, requiresApproval, instructions }].",
      inputSchema: obj(
        {
          name: s,
          description: s,
          stages: {
            type: "array",
            items: obj(
              { name: s, harness: s, capability: s, requiresApproval: { type: "boolean" }, approvalTiming: { type: "string", enum: ["before", "after"] }, onRejectStageId: s, instructions: s },
              ["name"],
            ),
          },
        },
        ["name", "stages"],
      ),
      handler: async (a) => bus.pipes.create(a as CreatePipeInput),
    },
    {
      name: "start_pipe",
      description: "Dispara um pipe num projeto. Cada etapa é delegada pelo Office Bus (roteamento, worktrees, hooks); etapas com gate pausam para aprovação.",
      inputSchema: obj({ pipeId: s, projectId: s, title: s }, ["pipeId", "projectId"]),
      handler: async (a) => bus.pipes.start({ pipeId: str(a.pipeId) ?? "", projectId: str(a.projectId) ?? "", title: str(a.title) }),
    },
    {
      name: "approve_pipe_stage",
      description:
        "Decisão humana na etapa atual. Sem reject: aprova e continua (comment vira contexto da próxima etapa). Com reject=true: pede ajuste com feedback e volta para targetStageId (a própria etapa = refazer; omitido = onRejectStageId ou etapa anterior).",
      inputSchema: obj({ runId: s, comment: s, reject: { type: "boolean" }, feedback: s, targetStageId: s }, ["runId"]),
      handler: async (a) =>
        a.reject === true
          ? bus.pipes.reject(str(a.runId) ?? "", { feedback: str(a.feedback) ?? str(a.comment), targetStageId: str(a.targetStageId), by: "human" })
          : bus.pipes.approve(str(a.runId) ?? "", { comment: str(a.comment) }),
    },
    {
      name: "reject_pipe_stage",
      description:
        "Para agentes: a etapa atual (ex.: Revisar/Testar) encontrou problemas. Envia o run de volta para onRejectStageId (ex.: Codar) com os achados em reason. Respeita maxAutoLoops: passou do limite, pausa para decisão humana.",
      inputSchema: obj({ runId: s, reason: s, targetStageId: s }, ["runId", "reason"]),
      handler: async (a) => bus.pipes.stageFail(str(a.runId) ?? "", { reason: str(a.reason) ?? "", targetStageId: str(a.targetStageId) }),
    },
    {
      name: "advance_pipe",
      description: "Conclui a etapa atual (se rodando) e inicia a próxima.",
      inputSchema: obj({ runId: s }, ["runId"]),
      handler: async (a) => bus.pipes.advance(str(a.runId) ?? ""),
    },
    {
      name: "sync_hooks",
      description: "Traduz hooks canônicos para cada harness (.claude/settings.json, .cursor/hooks.json ou wrapper Butler).",
      inputSchema: obj({ dir: s, harnesses: { type: "array", items: s }, dryRun: { type: "boolean" } }),
      handler: async (a) => bus.syncHooks({ dir: str(a.dir), harnesses: strArr(a.harnesses), dryRun: a.dryRun === true }),
    },
    {
      name: "log_learning",
      description: "Registra um aprendizado (append-only) em 04-Reflexoes/APRENDIZADOS.md.",
      inputSchema: obj({ text: s }, ["text"]),
      handler: async (a) => ({ line: await bus.logLearning(str(a.text) ?? "") }),
    },
  ];
}

export const MCP_PROTOCOL_VERSION = "2025-03-26";

async function handleOne(bus: OfficeBus, tools: ToolDef[], msg: JsonRpcRequest): Promise<unknown | undefined> {
  const id = msg.id ?? null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(-32600, "Invalid Request");
  const isNotification = msg.id === undefined;
  try {
    switch (msg.method) {
      case "initialize":
        return reply({
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "butler-office-bus", version: "0.1.0" },
          instructions: "Office Bus do Butler Office: delegue tarefas, faça handoff e registre aprendizados.",
        });
      case "notifications/initialized":
      case "notifications/cancelled":
        return undefined;
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case "tools/call": {
        const name = str(msg.params?.name);
        const tool = tools.find((t) => t.name === name);
        if (!tool) return fail(-32602, "Unknown tool: " + name);
        const args = (msg.params?.arguments as Record<string, unknown>) ?? {};
        try {
          const data = await tool.handler(args);
          return reply({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: { result: data }, isError: false });
        } catch (err) {
          // Shell injection in hooks is a client error: HTTP 400, not a tool-level soft failure.
          if (err instanceof UnsafeCommandError) return { ...fail(-32602, err.message), httpStatus: 400 };
          return reply({ content: [{ type: "text", text: (err as Error).message }], isError: true });
        }
      }
      default:
        return isNotification ? undefined : fail(-32601, "Method not found: " + msg.method);
    }
  } catch (err) {
    return fail(-32603, (err as Error).message);
  }
}

/** Office Bus MCP endpoint (JSON-RPC 2.0 over HTTP POST, supports batches). */
export function mcpHandler(bus: OfficeBus, extras?: McpExtras) {
  const tools = buildTools(bus, extras);
  return async (req: Request, res: Response) => {
    const body: unknown = req.body;
    if (body === undefined || body === null || (typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 0 && req.headers["content-type"]?.includes("json") !== true)) {
      res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    if (Array.isArray(body)) {
      const raw = (await Promise.all(body.map((m) => handleOne(bus, tools, m as JsonRpcRequest)))).filter((x) => x !== undefined);
      const bad = raw.some((x) => (x as { httpStatus?: number }).httpStatus === 400);
      const out = raw.map((x) => {
        const { httpStatus: _h, ...rest } = x as { httpStatus?: number };
        return rest;
      });
      if (!out.length) res.status(202).end();
      else res.status(bad ? 400 : 200).json(out);
      return;
    }
    const out = await handleOne(bus, tools, body as JsonRpcRequest);
    if (out === undefined) res.status(202).end();
    else {
      const { httpStatus, ...rest } = out as { httpStatus?: number };
      res.status(httpStatus ?? 200).json(rest);
    }
  };
}
