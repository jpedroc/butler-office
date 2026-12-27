import type { Request, Response } from "express";
import type { OfficeBus } from "./bus.js";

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

export function buildTools(bus: OfficeBus): ToolDef[] {
  const obj = (props: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties: props, required });
  const s = { type: "string" };
  return [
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
      inputSchema: obj({ projectId: s, prompt: s, capabilities: { type: "array", items: s }, harness: s, agentId: s }, ["projectId", "prompt"]),
      handler: async (a) => {
        const r = await bus.delegate({ projectId: str(a.projectId) ?? "", prompt: str(a.prompt) ?? "", capabilities: strArr(a.capabilities), harness: str(a.harness), agentId: str(a.agentId) });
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
      name: "propose_skill",
      description: "Propõe uma skill minerada. Sempre nasce como rascunho (gate de revisão humana).",
      inputSchema: obj({ name: s, description: s, body: s }, ["name"]),
      handler: async (a) => {
        await bus.checkSecrets((str(a.body) ?? "") + " " + (str(a.description) ?? ""));
        return bus.skills.create({ name: str(a.name) ?? "", description: str(a.description), body: str(a.body), source: "mcp" });
      },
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
export function mcpHandler(bus: OfficeBus) {
  const tools = buildTools(bus);
  return async (req: Request, res: Response) => {
    const body: unknown = req.body;
    if (body === undefined || body === null || (typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 0 && req.headers["content-type"]?.includes("json") !== true)) {
      res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handleOne(bus, tools, m as JsonRpcRequest)))).filter((x) => x !== undefined);
      if (!out.length) res.status(202).end();
      else res.json(out);
      return;
    }
    const out = await handleOne(bus, tools, body as JsonRpcRequest);
    if (out === undefined) res.status(202).end();
    else res.json(out);
  };
}
