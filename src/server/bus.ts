import { randomUUID } from "node:crypto";
import path from "node:path";
import type { ConnectorRegistry, RouteDecision } from "../connectors/registry.js";
import type { Agent, Gate, Hook, HookEvent, Project, Session } from "../shared/types.js";
import { appendLine, JsonDirStore, NotFoundError, ProjectStore, SkillStore, ValidationError } from "./store.js";
import { WorktreeCoordinator } from "./worktree.js";

export class GateBlockedError extends Error {
  constructor(public readonly gate: Gate, message: string) {
    super(message);
  }
}

export const SECRET_RE =
  /(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b\d{3}\.\d{3}\.\d{3}-\d{2}\b)/;
export const MERGE_DEPLOY_RE = /\b(merge|deploy|publicar|release|produ[cç][aã]o)\b/i;

export interface DelegateRequest {
  projectId: string;
  prompt: string;
  capabilities?: string[];
  harness?: string;
  agentId?: string;
  /** false = register the session without executing it (demo seeding). */
  run?: boolean;
}

export interface DelegateResponse {
  session: Session;
  route: { harness: string; reason: string };
  /** Resolves when the harness run finishes. */
  done: Promise<Session>;
}

const now = () => new Date().toISOString();
const shortId = () => randomUUID().replace(/-/g, "").slice(0, 8);

/** Infers capabilities from a natural-language request (Chat do Mordomo). */
export function inferCapabilities(message: string): string[] {
  const m = message.toLowerCase();
  const caps: string[] = [];
  if (/emulador|mobile|celular|android|ios|apk/.test(m)) caps.push("mobile_emulator");
  if (/integra[cç][aã]o interna|internal/.test(m)) caps.push("internal_integrations");
  if (/revis|review|auditar/.test(m)) caps.push("code_review");
  if (/\bapi\b|backend|endpoint|banco/.test(m)) caps.push("api_backend");
  if (/deploy|pipeline|\bci\b|infra/.test(m)) caps.push("devops");
  if (/front|tela|\bui\b|layout|css/.test(m)) caps.push("frontend");
  if (/teste|test/.test(m) && !caps.length) caps.push("tests");
  if (!caps.length) caps.push("code_edit");
  return caps;
}

/**
 * Office Bus: the single coordination point used by the UI, the REST API and
 * the MCP endpoint. Applies gates, fires hooks, routes to harness connectors,
 * isolates parallel writers and persists state with optimistic locking.
 */
export class OfficeBus {
  readonly projects: ProjectStore;
  readonly agents: JsonDirStore<Agent>;
  readonly hooks: JsonDirStore<Hook>;
  readonly gates: JsonDirStore<Gate>;
  readonly skills: SkillStore;
  readonly coordinator: WorktreeCoordinator;

  constructor(
    readonly brainDir: string,
    readonly registry: ConnectorRegistry,
    private readonly opts: { simulatedDelayMs?: number } = {},
  ) {
    const setup = path.join(brainDir, "06-Setup");
    this.projects = new ProjectStore(brainDir);
    this.agents = new JsonDirStore<Agent>(path.join(setup, "agents"), (r) => ({
      id: r.id,
      name: r.name ?? r.id,
      role: r.role ?? "",
      harness: r.harness ?? "cursor",
      capabilities: r.capabilities ?? [],
      description: r.description ?? "",
      enabled: r.enabled ?? true,
    }));
    this.hooks = new JsonDirStore<Hook>(path.join(setup, "hooks"), (r) => ({
      id: r.id,
      name: r.name ?? r.id,
      event: r.event ?? "sessionStart",
      action: r.action ?? "",
      description: r.description ?? "",
      enabled: r.enabled ?? true,
    }));
    this.gates = new JsonDirStore<Gate>(path.join(setup, "gates"), (r) => ({
      id: r.id,
      name: r.name ?? r.id,
      mode: r.mode === "warn" ? "warn" : "block",
      trigger: r.trigger ?? "custom",
      description: r.description ?? "",
      enabled: r.enabled ?? true,
    }));
    this.skills = new SkillStore(path.join(setup, "skills"));
    this.coordinator = new WorktreeCoordinator({
      isolationEnabled: async () => (await this.activeGates("parallel_writers")).length > 0,
    });
  }

  private sessionLog(id: string) {
    return path.join(this.brainDir, ".butler-office", "sessions", id + ".log");
  }

  private async activeGates(trigger: Gate["trigger"]): Promise<Gate[]> {
    return (await this.gates.list()).filter((g) => g.enabled && g.trigger === trigger);
  }

  private async fireHooks(event: HookEvent): Promise<string[]> {
    const hooks = (await this.hooks.list()).filter((h) => h.enabled && h.event === event);
    return hooks.map((h) => "🪝 " + event + ": " + h.name + " → " + h.action);
  }

  /** Checks the secret/PII gate for any free text. */
  async checkSecrets(text: string): Promise<string[]> {
    const notes: string[] = [];
    if (!SECRET_RE.test(text)) return notes;
    for (const g of await this.activeGates("secret_pii")) {
      if (g.mode === "block") throw new GateBlockedError(g, "Gate '" + g.name + "' bloqueou: o texto parece conter segredo ou dado pessoal.");
      notes.push("⚠️ gate " + g.name + ": possível segredo/PII no texto");
    }
    return notes;
  }

  async findSession(sessionId: string): Promise<{ project: Project; session: Session }> {
    for (const project of await this.projects.list()) {
      const session = project.sessions.find((s) => s.id === sessionId);
      if (session) return { project, session };
    }
    throw new NotFoundError("Sessão não encontrada: " + sessionId);
  }

  private async patchSession(projectId: string, sessionId: string, patch: (s: Session) => Partial<Session>): Promise<Session> {
    let updated: Session | undefined;
    await this.projects.mutate(projectId, (p) => ({
      sessions: p.sessions.map((s) => (s.id === sessionId ? (updated = { ...s, ...patch(s) }) : s)),
    }));
    if (!updated) throw new NotFoundError("Sessão não encontrada: " + sessionId);
    return updated;
  }

  private route(capabilities: string[], harness?: string): RouteDecision {
    return this.registry.route(capabilities, harness);
  }

  async delegate(req: DelegateRequest): Promise<DelegateResponse> {
    if (!req.prompt?.trim()) throw new ValidationError("prompt é obrigatório");
    const project = await this.projects.get(req.projectId);
    let capabilities = req.capabilities ?? [];
    let preferred = req.harness;
    if (req.agentId) {
      const agent = await this.agents.get(req.agentId);
      if (!capabilities.length) capabilities = agent.capabilities;
      preferred = preferred ?? agent.harness;
    }
    if (!capabilities.length) capabilities = inferCapabilities(req.prompt);

    const notes = await this.checkSecrets(req.prompt);
    const decision = this.route(capabilities, preferred);
    const connector = decision.connector;
    const taskId = shortId();
    const alloc = await this.coordinator.allocate({
      projectId: project.id,
      repoPath: project.repoPath,
      harness: connector.id,
      taskId,
      capabilities,
      active: project.sessions,
    });

    let waiting = false;
    if (MERGE_DEPLOY_RE.test(req.prompt)) {
      for (const g of await this.activeGates("merge_deploy")) {
        if (g.mode === "block") waiting = true;
        notes.push((g.mode === "block" ? "⛔ " : "⚠️ ") + "gate " + g.name + (g.mode === "block" ? ": aguardando aprovação humana" : ""));
      }
    }

    const hookLines = await this.fireHooks("sessionStart");
    let session!: Session;
    await this.projects.mutate(project.id, (p) => {
      const used = new Set(p.sessions.filter((s) => s.status === "running" || s.status === "waiting").map((s) => s.desk));
      let desk = 0;
      while (used.has(desk)) desk++;
      session = {
        id: taskId,
        projectId: p.id,
        harness: connector.id,
        agentId: req.agentId,
        task: req.prompt.trim(),
        capabilities,
        branch: alloc.branch,
        worktree: alloc.worktree,
        isolated: alloc.isolated,
        status: waiting ? "waiting" : "running",
        desk,
        startedAt: now(),
        routeReason: decision.reason,
        log: [
          "📨 Mordomo → " + connector.name + " (" + decision.reason + ")",
          ...(alloc.isolated ? ["🌿 worktree isolado: " + alloc.branch] : []),
          ...notes,
          ...hookLines,
        ],
      };
      return { status: "active", sessions: [...p.sessions, session] };
    });
    await appendLine(this.sessionLog(taskId), session.log.join("\n"));

    const done = waiting || req.run === false ? Promise.resolve(session) : this.run(session);
    return { session, route: { harness: connector.id, reason: decision.reason }, done };
  }

  /** Executes a session through its harness and records the outcome. */
  private async run(session: Session): Promise<Session> {
    const connector = this.registry.get(session.harness);
    if (!connector) throw new NotFoundError("Conector não registrado: " + session.harness);
    const result = await connector.runTask({
      taskId: session.id,
      projectId: session.projectId,
      prompt: session.task,
      capabilities: session.capabilities,
      cwd: session.worktree.startsWith("(") ? undefined : session.worktree,
      branch: session.branch,
    });
    if (result.mode === "simulated" && this.opts.simulatedDelayMs) {
      await new Promise((r) => setTimeout(r, this.opts.simulatedDelayMs));
    }
    const hookLines = await this.fireHooks(result.ok ? "stop" : "postToolUseFailure");
    const lines = [...result.log, ...hookLines];
    await appendLine(this.sessionLog(session.id), lines.join("\n"));
    return this.patchSession(session.projectId, session.id, (s) => ({
      status: result.ok ? "done" : "error",
      log: [...s.log, ...lines],
    }));
  }

  /** Human approval for a session held by a gate. */
  async approve(sessionId: string): Promise<{ session: Session; done: Promise<Session> }> {
    const { project, session } = await this.findSession(sessionId);
    if (session.status !== "waiting") throw new ValidationError("Sessão não está aguardando aprovação");
    const s = await this.patchSession(project.id, sessionId, (cur) => ({ status: "running", log: [...cur.log, "✅ aprovado por humano"] }));
    return { session: s, done: this.run(s) };
  }

  /** Hands a session over to another harness, keeping its branch/worktree. */
  async handoff(input: { sessionId: string; toHarness: string; note?: string }): Promise<DelegateResponse> {
    const { project, session } = await this.findSession(input.sessionId);
    const target = this.registry.get(input.toHarness);
    if (!target || !this.registry.isEnabled(target.id)) throw new ValidationError("Harness indisponível: " + input.toHarness);
    for (const cap of session.capabilities) {
      const owner = this.registry.exclusiveOwner(cap);
      if (owner && owner.id !== target.id) throw new ValidationError(cap + " é exclusivo de " + owner.id);
    }
    const hookLines = await this.fireHooks("handoff");
    const id = shortId();
    let next!: Session;
    await this.projects.mutate(project.id, (p) => {
      const sessions = p.sessions.map((s) =>
        s.id === session.id ? { ...s, status: "handoff" as const, log: [...s.log, "🤝 handoff → " + target.name + (input.note ? ": " + input.note : "")] } : s,
      );
      next = {
        ...session,
        id,
        harness: target.id,
        status: "running",
        startedAt: now(),
        routeReason: "handoff de " + session.harness,
        log: ["🤝 handoff de " + session.harness + " (" + session.id + ")" + (input.note ? ": " + input.note : ""), ...hookLines],
      };
      return { sessions: [...sessions, next] };
    });
    await appendLine(this.sessionLog(id), next.log.join("\n"));
    return { session: next, route: { harness: target.id, reason: "handoff" }, done: this.run(next) };
  }

  /** Chat do Mordomo: tiny command language on top of delegate(). */
  async chat(input: { projectId: string; message: string }): Promise<{ reply: string; session?: Session }> {
    const msg = input.message?.trim() ?? "";
    if (!msg) throw new ValidationError("mensagem vazia");
    const project = await this.projects.get(input.projectId);
    if (/^(status|quem est[aá]|resumo)/i.test(msg)) {
      const active = project.sessions.filter((s) => s.status === "running" || s.status === "waiting");
      return {
        reply: active.length
          ? project.name + ": " + active.map((s) => s.harness + " (" + s.status + ", " + s.branch + ")").join(" · ")
          : project.name + ": nenhum agente ativo.",
      };
    }
    const res = await this.delegate({ projectId: project.id, prompt: msg });
    return {
      reply: "Encaminhei para " + res.route.harness + " — " + res.route.reason + (res.session.isolated ? " · worktree " + res.session.branch : ""),
      session: res.session,
    };
  }

  /** Append-only learning log (passes through the secret gate). */
  async logLearning(text: string): Promise<string> {
    await this.checkSecrets(text);
    const line = "- " + now().slice(0, 10) + " — " + text.trim();
    await appendLine(path.join(this.brainDir, "04-Reflexoes", "APRENDIZADOS.md"), line);
    return line;
  }
}
