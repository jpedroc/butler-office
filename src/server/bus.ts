import { assertSafeHook } from "./security.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { ConnectorRegistry, RouteDecision } from "../connectors/registry.js";
import type { CanonicalHook, HookSyncResult } from "../connectors/hooks.js";
import { HOOK_EVENTS, type Agent, type Gate, type GateTrigger, type Hook, type HookEvent, type Project, type Session, type SessionHistory, type SessionMessage, type Skill } from "../shared/types.js";
import { appendLine, ConflictError, JsonDirStore, NotFoundError, ProjectStore, SkillStore, ValidationError } from "./store.js";
import {
  CONNECTOR_PRESETS,
  createDeclarativeConnector,
  deleteConnectorDef,
  saveConnectorDef,
  validateConnectorDef,
  type DeclarativeConnectorDef,
} from "../connectors/custom.js";
import type { ConnectorInfo } from "../connectors/types.js";
import { portsInUse, WorktreeCoordinator, type Allocation } from "./worktree.js";
import { InsightService, sampleTouchedFiles } from "./insights.js";
import { existsSync } from "node:fs";

export interface WorktreeInfo {
  sessionId: string;
  projectId: string;
  harness: string;
  focus: string;
  branch: string;
  path: string;
  assignedPort?: number;
  envIsolated: boolean;
  dbIsolated: boolean;
  real: boolean;
  active: boolean;
  cleaned: boolean;
}
import { PipeService } from "./pipes.js";

export class ForbiddenError extends Error {}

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
  /** Short focus label for the nameplate (Back, Front, Incidente, Obs...). */
  focus?: string;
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
const GENERAL_PROJECT_ID = "sessao-geral";
const shortId = () => randomUUID().replace(/-/g, "").slice(0, 8);

const FOCUS_BY_CAP: Record<string, string> = {
  api_backend: "API",
  mobile_emulator: "Emulador",
  internal_integrations: "Integração",
  code_review: "Review",
  frontend: "Front",
  devops: "Deploy",
  tests: "Testes",
  docs: "Docs",
  refactor: "Refactor",
  code_edit: "Code",
};
export const defaultFocus = (caps: string[]) => (caps.length ? FOCUS_BY_CAP[caps[0]!] ?? caps[0]! : "Geral");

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

export function inferHookEvent(text: string): HookEvent {
  const t = text.toLowerCase();
  if (/falha|erro|failure/.test(t)) return "postToolUseFailure";
  if (/compact/.test(t)) return "preCompact";
  if (/handoff/.test(t)) return "handoff";
  if (/posttooluse|afterfileedit|(ap[oó]s|depois).{0,20}(ferramenta|edi)/.test(t)) return "postToolUse";
  if (/\bstop\b|\bfim\b|final|encerr/.test(t)) return "stop";
  return "sessionStart";
}

export function inferGateTrigger(text: string): GateTrigger {
  const t = text.toLowerCase();
  if (/merge|deploy|produ/.test(t)) return "merge_deploy";
  if (/segredo|secret|token|pii|senha|chave/.test(t)) return "secret_pii";
  if (/paralel|worktree/.test(t)) return "parallel_writers";
  if (/skill/.test(t)) return "skill_promotion";
  return "custom";
}

export interface CreateHookInput {
  name: string;
  event?: HookEvent;
  action?: string;
  command?: string;
  harnesses?: "all" | string[];
  description?: string;
}

/**
 * Office Bus: the single coordination point used by the UI, the REST API and
 * the MCP endpoint. Applies gates, fires hooks, routes to harness connectors,
 * isolates parallel writers and persists state with optimistic locking.
 */

/** Internal wrapper-hook lines belong in the session log, not in the conversation shown by Ver histórico. */
export function isWrapperHookLine(line: string): boolean {
  const t = line.trim();
  return /^\[[^\]]+\]\s+🪝\s+wrapper\b/.test(t) || /^🪝\s+(sessionStart|stop|postToolUseFailure|preToolUse|userPromptSubmit)\b/.test(t);
}

export function stripWrapperHookLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !isWrapperHookLine(line))
    .join("\n")
    .trim();
}

export class OfficeBus {
  readonly projects: ProjectStore;
  readonly agents: JsonDirStore<Agent>;
  readonly hooks: JsonDirStore<Hook>;
  readonly gates: JsonDirStore<Gate>;
  readonly skills: SkillStore;
  readonly coordinator: WorktreeCoordinator;
  /** Visual development pipelines (templates + runs). */
  readonly pipes: PipeService;
  private readonly runningControllers = new Map<string, AbortController>();
  /** Conflicts, diffs, attention inbox and usage metrics. */
  readonly insights: InsightService;

  constructor(
    readonly brainDir: string,
    readonly registry: ConnectorRegistry,
    private readonly opts: { simulatedDelayMs?: number; simulate?: boolean; pipeAutoRun?: boolean } = {},
  ) {
    const setup = path.join(brainDir, "06-Setup");
    this.pipes = new PipeService(this, { autoRun: opts.pipeAutoRun });
    this.insights = new InsightService(this);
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
      ...(r.command ? { command: r.command } : {}),
      harnesses: Array.isArray(r.harnesses) && r.harnesses.length ? r.harnesses.filter((x): x is string => typeof x === "string") : "all",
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

  /** Canonical hooks targeting a harness (enabled only). */
  async hooksFor(harness: string): Promise<CanonicalHook[]> {
    return (await this.hooks.list()).filter((h) => h.enabled && (h.harnesses === "all" || h.harnesses.includes(harness)));
  }

  /** Log lines describing how hooks of an event run for a harness (native vs wrapper). */
  private async fireHooks(event: HookEvent, harness: string): Promise<string[]> {
    const connector = this.registry.get(harness);
    return (await this.hooksFor(harness))
      .filter((h) => h.event === event)
      .map((h) => {
        const native = connector?.hookMode(event) === "native";
        return "🪝 " + event + ": " + h.name + (native ? " (nativo em " + connector!.hookFile + ")" : " (wrapper Butler)");
      });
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
    if (preferred && !this.registry.get(preferred)) throw new ValidationError("harness desconhecido: " + preferred);
    if (req.agentId) {
      const agent = await this.agents.get(req.agentId);
      if (!capabilities.length) capabilities = agent.capabilities;
      preferred = preferred ?? agent.harness;
    }
    // An explicit harness without capabilities = "spawn a session on that harness".
    if (!capabilities.length && !preferred) capabilities = inferCapabilities(req.prompt);

    const notes = await this.checkSecrets(req.prompt);
    const decision = this.route(capabilities, preferred);
    const connector = decision.connector;
    const taskId = shortId();
    const isolation = await this.coordinator.isolationEnabled();
    let alloc!: Allocation;

    let waiting = false;
    if (MERGE_DEPLOY_RE.test(req.prompt)) {
      for (const g of await this.activeGates("merge_deploy")) {
        if (g.mode === "block") waiting = true;
        notes.push((g.mode === "block" ? "⛔ " : "⚠️ ") + "gate " + g.name + (g.mode === "block" ? ": aguardando aprovação humana" : ""));
      }
    }

    const focus = (req.focus?.trim() || defaultFocus(capabilities)).slice(0, 14);
    const hookLines = await this.fireHooks("sessionStart", connector.id);
    // dev-server ports are machine-wide: collect the ones held in other projects too
    const otherPorts = portsInUse((await this.projects.list()).filter((p) => p.id !== project.id).flatMap((p) => p.sessions));
    let session!: Session;
    await this.projects.mutate(project.id, (p) => {
      const used = new Set(p.sessions.filter((s) => s.status === "running" || s.status === "waiting").map((s) => s.desk));
      let desk = 0;
      while (used.has(desk)) desk++;
      // planned against the fresh, locked state: concurrent writers never share a checkout
      alloc = this.coordinator.plan({ projectId: p.id, repoPath: p.repoPath, harness: connector.id, taskId, capabilities, active: p.sessions, isolation, usedPorts: otherPorts });
      const hasRepo = !!p.repoPath && existsSync(path.join(p.repoPath, ".git"));
      session = {
        id: taskId,
        projectId: p.id,
        harness: connector.id,
        focus,
        agentId: req.agentId,
        task: req.prompt.trim(),
        capabilities,
        branch: alloc.branch,
        worktree: alloc.worktree,
        isolated: alloc.isolated,
        status: waiting ? "waiting" : "running",
        desk,
        startedAt: now(),
        messages: [{ role: "user", text: req.prompt.trim(), at: now() }],
        routeReason: decision.reason,
        assignedPort: alloc.assignedPort,
        // demo/simulation: plausible file metadata so conflicts and diffs work out of the box
        touchedFiles: hasRepo ? undefined : sampleTouchedFiles({ focus, task: req.prompt, capabilities }),
        log: [
          "📨 Mordomo → " + connector.name + " [" + focus + "] (" + decision.reason + ")",
          ...(alloc.isolated ? ["🌿 worktree isolado: " + alloc.branch + (alloc.assignedPort ? " · porta :" + alloc.assignedPort : "")] : []),
          ...notes,
          ...hookLines,
        ],
      };
      return { status: "active", sessions: [...p.sessions, session] };
    });
    const mat = await this.coordinator.materialize(alloc, project.repoPath, taskId);
    if (alloc.real) {
      const extra = [
        ...(mat.envIsolated ? ["🔐 .env isolado: PORT=" + alloc.assignedPort + (mat.dbIsolated ? " + DATABASE_URL _wt_" + taskId : "")] : []),
      ];
      session = await this.patchSession(project.id, taskId, (cur) => ({
        baseRef: mat.baseRef,
        envIsolated: mat.envIsolated,
        dbIsolated: mat.dbIsolated,
        log: [...cur.log, ...extra],
      }));
    }
    await appendLine(this.sessionLog(taskId), session.log.join("\n"));

    const done = waiting || req.run === false ? Promise.resolve(session) : this.run(session);
    return { session, route: { harness: connector.id, reason: decision.reason }, done };
  }

  /** Executes a session through its harness and records the outcome. */
  private async run(session: Session): Promise<Session> {
    const connector = this.registry.get(session.harness);
    if (!connector) throw new NotFoundError("Conector não registrado: " + session.harness);
    const ac = new AbortController();
    this.runningControllers.set(session.id, ac);
    let result;
    try {
      result = await connector.runTask({
        taskId: session.id,
        projectId: session.projectId,
        prompt: session.task,
        capabilities: session.capabilities,
        cwd: session.worktree.startsWith("(") ? undefined : session.worktree,
        branch: session.branch,
        wrapperHooks: await this.hooksFor(connector.id),
        signal: ac.signal,
      });
    } finally {
      this.runningControllers.delete(session.id);
    }
    if (result.mode === "simulated" && this.opts.simulatedDelayMs) {
      await new Promise((r) => setTimeout(r, this.opts.simulatedDelayMs));
    }
    const hookLines = await this.fireHooks(result.ok ? "stop" : "postToolUseFailure", connector.id);
    const lines = [...result.log, ...hookLines];
    await appendLine(this.sessionLog(session.id), lines.join("\n"));
    const finishedAt = now();
    const replyText = stripWrapperHookLines(result.log.join("\n"));
    return this.patchSession(session.projectId, session.id, (s) => {
      const prevMsgs = s.messages ?? [{ role: "user" as const, text: s.task, at: s.startedAt }];
      const nextMsgs = replyText ? [...prevMsgs, { role: "assistant" as const, text: replyText, at: finishedAt }] : prevMsgs;
      return s.status === "running"
        ? { status: result.ok ? "done" : "error", finishedAt, log: [...s.log, ...lines], messages: nextMsgs }
        : { log: [...s.log, ...lines], messages: nextMsgs };
    });
  }

  /** Human approval for a session held by a gate. */
  async approve(sessionId: string): Promise<{ session: Session; done: Promise<Session> }> {
    const { project, session } = await this.findSession(sessionId);
    if (session.status !== "waiting") throw new ValidationError("Sessão não está aguardando aprovação");
    const s = await this.patchSession(project.id, sessionId, (cur) => ({ status: "running", log: [...cur.log, "✅ aprovado por humano"] }));
    return { session: s, done: this.run(s) };
  }

  /** Ends a session manually (frees its desk). */
  async stop(sessionId: string): Promise<Session> {
    const { project, session } = await this.findSession(sessionId);
    if (session.status !== "running" && session.status !== "waiting") throw new ValidationError("Sessão já encerrada");
    const ac = this.runningControllers.get(sessionId);
    if (ac) {
      ac.abort();
      this.runningControllers.delete(sessionId);
    }
    return this.patchSession(project.id, sessionId, (cur) => ({ status: "done", finishedAt: now(), log: [...cur.log, "⏹ encerrada manualmente"] }));
  }

  /** Diff review comment: goes into the session log AND its task context (any re-run/handoff carries it). */
  async comment(sessionId: string, input: { file?: string; line?: number; comment?: string }): Promise<Session> {
    const text = input.comment?.trim();
    if (!text) throw new ValidationError("comment é obrigatório");
    const file = input.file?.trim() || "geral";
    await this.checkSecrets(text);
    const { project } = await this.findSession(sessionId);
    const where = file + (input.line ? ":" + input.line : "");
    const line = "💬 review em " + where + " — " + text;
    await appendLine(this.sessionLog(sessionId), line);
    return this.patchSession(project.id, sessionId, (cur) => ({
      comments: [...(cur.comments ?? []), { file, line: input.line, comment: text, at: now() }],
      task: cur.task + "\n[Review humano] " + where + ": " + text,
      log: [...cur.log, line],
    }));
  }

  /** Worktree metadata (persisted with the sessions in .butler-office/state.json). */
  async worktrees(): Promise<WorktreeInfo[]> {
    const out: WorktreeInfo[] = [];
    for (const p of await this.projects.list()) {
      for (const s of p.sessions) {
        if (!s.isolated || s.status === "handoff") continue;
        out.push({
          sessionId: s.id,
          projectId: p.id,
          harness: s.harness,
          focus: s.focus,
          branch: s.branch,
          path: s.worktree,
          assignedPort: s.assignedPort,
          envIsolated: !!s.envIsolated,
          dbIsolated: !!s.dbIsolated,
          real: !!p.repoPath && !s.worktree.startsWith("("),
          active: (s.status === "running" || s.status === "waiting") && !s.worktreeCleaned,
          cleaned: !!s.worktreeCleaned,
        });
      }
    }
    return out;
  }

  /** Removes worktrees of finished sessions (branches/commits are kept) and frees their ports. */
  async cleanupWorktrees(): Promise<{ removed: WorktreeInfo[]; freedPorts: number[] }> {
    const removed: WorktreeInfo[] = [];
    for (const p of await this.projects.list()) {
      const activePaths = new Set(p.sessions.filter((s) => s.status === "running" || s.status === "waiting").map((s) => s.worktree));
      const stale = p.sessions.filter((s) => s.isolated && !s.worktreeCleaned && s.status !== "running" && s.status !== "waiting" && !activePaths.has(s.worktree));
      if (!stale.length) continue;
      for (const s of stale) {
        if (p.repoPath && existsSync(path.join(p.repoPath, ".git")) && path.resolve(s.worktree).startsWith(path.resolve(p.repoPath, ".worktrees"))) {
          await this.coordinator.remove(p.repoPath, s.worktree);
        }
      }
      const ids = new Set(stale.map((s) => s.id));
      await this.projects.mutate(p.id, (cur) => ({
        sessions: cur.sessions.map((s) => (ids.has(s.id) ? { ...s, worktreeCleaned: true, log: [...s.log, "🧹 worktree removido" + (s.assignedPort ? " · porta :" + s.assignedPort + " liberada" : "")] } : s)),
      }));
      for (const s of stale)
        removed.push({
          sessionId: s.id,
          projectId: p.id,
          harness: s.harness,
          focus: s.focus,
          branch: s.branch,
          path: s.worktree,
          assignedPort: s.assignedPort,
          envIsolated: !!s.envIsolated,
          dbIsolated: !!s.dbIsolated,
          real: !!p.repoPath && !s.worktree.startsWith("("),
          active: false,
          cleaned: true,
        });
    }
    return { removed, freedPorts: removed.map((r) => r.assignedPort).filter((x): x is number => !!x) };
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
    const hookLines = await this.fireHooks("handoff", target.id);
    const id = shortId();
    let next!: Session;
    await this.projects.mutate(project.id, (p) => {
      const sessions = p.sessions.map((s) =>
        s.id === session.id ? { ...s, status: "handoff" as const, finishedAt: now(), log: [...s.log, "🤝 handoff → " + target.name + (input.note ? ": " + input.note : "")] } : s,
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

  /* ------------------------- Butler as creator ------------------------- */

  private validateHarnesses(h: unknown): "all" | string[] {
    if (h === undefined || h === null || h === "all") return "all";
    if (!Array.isArray(h) || !h.length) throw new ValidationError("harnesses deve ser \"all\" ou lista de harnesses");
    for (const id of h) if (typeof id !== "string" || !this.registry.get(id)) throw new ValidationError("harness desconhecido: " + String(id));
    return h as string[];
  }

  async createAgent(input: { name: string; role?: string; harness?: string; capabilities?: string[]; description?: string }): Promise<Agent> {
    if (!input.name?.trim()) throw new ValidationError("name é obrigatório");
    const capabilities = input.capabilities?.length ? input.capabilities : inferCapabilities((input.role ?? "") + " " + input.name);
    const harness = input.harness ?? this.registry.route(capabilities).connector.id;
    if (!this.registry.get(harness)) throw new ValidationError("harness desconhecido: " + harness);
    await this.checkSecrets(JSON.stringify(input));
    return this.agents.create({ name: input.name.trim(), role: input.role ?? "", harness, capabilities, description: input.description ?? "", enabled: true });
  }

  /** Skills created by the Butler are ALWAYS drafts (human review gate). */
  async createSkill(input: { name: string; description?: string; body?: string; source?: string }): Promise<Skill> {
    await this.checkSecrets((input.body ?? "") + " " + (input.description ?? "") + " " + input.name);
    return this.skills.create({ ...input, source: input.source ?? "mordomo" });
  }

  async createHook(input: CreateHookInput): Promise<Hook> {
    if (!input.name?.trim()) throw new ValidationError("name é obrigatório");
    const event = input.event ?? "sessionStart";
    if (!HOOK_EVENTS.includes(event)) throw new ValidationError("evento inválido: " + event);
    const harnesses = this.validateHarnesses(input.harnesses);
    assertSafeHook({ action: input.action, command: input.command });
    await this.checkSecrets((input.action ?? "") + " " + (input.command ?? ""));
    return this.hooks.create({
      name: input.name.trim(),
      event,
      action: input.action ?? input.name.trim(),
      ...(input.command ? { command: input.command } : {}),
      harnesses,
      description: input.description ?? "",
      enabled: true,
    });
  }

  async createGate(input: { name: string; mode?: "block" | "warn"; trigger?: GateTrigger; description?: string }): Promise<Gate> {
    if (!input.name?.trim()) throw new ValidationError("name é obrigatório");
    const mode = input.mode ?? "block";
    if (mode !== "block" && mode !== "warn") throw new ValidationError("mode deve ser block ou warn");
    return this.gates.create({ name: input.name.trim(), mode, trigger: input.trigger ?? inferGateTrigger(input.name + " " + (input.description ?? "")), description: input.description ?? "", enabled: true });
  }

  private mentionedHarnesses(text: string): string[] {
    const t = text.toLowerCase();
    return this.registry
      .list()
      .map((c) => ({ id: c.id, at: t.search(new RegExp("\\b(" + c.id + "|" + c.name.toLowerCase().replace(/[^a-z0-9 ]/g, "") + ")\\b")) }))
      .filter((x) => x.at >= 0)
      .sort((a, b) => a.at - b.at)
      .map((x) => x.id);
  }

  /* ------------------------- Zero-code connectors ------------------------- */

  /** Registers a declarative CLI harness (persisted in 06-Setup/connectors/<id>.json). */
  async registerConnector(input: unknown, opts: { persist?: boolean } = {}): Promise<ConnectorInfo> {
    let def: DeclarativeConnectorDef;
    try {
      def = validateConnectorDef(input);
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
    if (this.registry.get(def.id)) throw new ConflictError("Conector já existe: " + def.id);
    try {
      this.registry.register(createDeclarativeConnector(def, { simulate: this.opts.simulate }), opts.persist === false ? "runtime" : "brain");
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
    if (def.enabled === false) this.registry.setEnabled(def.id, false);
    if (opts.persist !== false) await saveConnectorDef(this.brainDir, def);
    return this.registry.info(def.id)!;
  }

  /** Removes a declarative connector. Built-ins are protected. */
  async removeConnector(id: string): Promise<void> {
    const origin = this.registry.origin(id);
    if (!origin) throw new NotFoundError("Conector não encontrado: " + id);
    if (origin === "builtin") throw new ForbiddenError("Conectores embutidos não podem ser removidos — desative pelo botão.");
    if (origin === "config") throw new ValidationError("Este conector está em butler-office.config.yaml — remova de lá.");
    this.registry.unregister(id);
    await deleteConnectorDef(this.brainDir, id);
  }

  /** "plugar opencode" / "criar conector Foo cli foo capacidades code_edit,docs". */
  private async handleConnectorCommand(message: string): Promise<{ reply: string; created: { kind: string; item: unknown } } | null> {
    const m =
      /^\s*(?:mordomo,?\s*)?(?:criar|crie|cria|plugar|plugue|pluga|adicionar|adicione|registrar|registre)\s+(?:o\s+|um\s+)?conector\s+(.+)$/is.exec(message) ??
      /^\s*(?:mordomo,?\s*)?(?:plugar|plugue|pluga|adicionar|adicione|registrar|registre)\s+(?:o\s+)?(opencode|hermes)\b.*$/is.exec(message);
    if (!m) return null;
    const rest = m[1]!.trim();
    const preset = CONNECTOR_PRESETS.find((p) => p.id === rest.split(/\s+/)[0]!.toLowerCase() || p.name.toLowerCase() === rest.toLowerCase());
    let def: unknown = preset;
    if (!preset) {
      const cli = /\b(?:cli|comando|bin[aá]rio)\s+([^\s,]+)/i.exec(rest)?.[1];
      const caps = /\bcapacidades?\s+(.+)$/i.exec(rest)?.[1];
      const name = rest.split(/\s+(?:cli|comando|bin[aá]rio|capacidades?)\s+/i)[0]!.trim();
      def = { name, cliCommand: cli ?? name.toLowerCase().replace(/[^a-z0-9._-]/g, ""), capabilities: caps ? caps.split(/[,\s]+/).filter(Boolean) : undefined };
    }
    const info = await this.registerConnector(def);
    return {
      reply: "🔌 Pluguei o conector '" + info.name + "' ($ " + info.cliCommand + ", " + info.capabilities.join(", ") + "). Já aparece no escritório, no + Sessão e no handoff.",
      created: { kind: "connector", item: info },
    };
  }

  /** "criar skill|hook|gate|agente ..." commands from the Butler Chat. */
  async handleCreateCommand(message: string): Promise<{ reply: string; created: { kind: string; item: unknown } } | null> {
    const connector = await this.handleConnectorCommand(message);
    if (connector) return connector;
    const m = /^\s*(?:mordomo,?\s*)?(?:criar|crie|cria|novo|nova)\s+(skill|hook|gate|agente|agent)\s+(.+)$/is.exec(message);
    if (!m) return null;
    const kind = m[1]!.toLowerCase();
    const rest = m[2]!.trim();
    const idx = rest.indexOf(":");
    const head = (idx >= 0 ? rest.slice(0, idx) : rest).trim();
    const tail = idx >= 0 ? rest.slice(idx + 1).trim() : "";
    const clean = (s: string) => s.replace(/\s+(para|pro|pra|no|na|em|ao|quando|com|usando|via|que)\s.*$/i, "").replace(/["']/g, "").trim();
    if (kind === "skill") {
      const s = await this.createSkill({ name: clean(head) || head, description: tail, body: tail ? "- " + tail + "\n" : "" });
      return { reply: "📜 Criei a skill '" + s.name + "' como rascunho — revise em Agentes & Skills.", created: { kind: "skill", item: s } };
    }
    if (kind === "hook") {
      const ids = this.mentionedHarnesses(head);
      const h = await this.createHook({ name: clean(head) || head, event: inferHookEvent(head), action: tail || clean(head), harnesses: ids.length ? ids : "all" });
      const target = h.harnesses === "all" ? "todos os harnesses" : h.harnesses.join(", ");
      return { reply: "🪝 Criei o hook '" + h.name + "' (" + h.event + ") para " + target + ". Use 'Sincronizar hooks' para exportar.", created: { kind: "hook", item: h } };
    }
    if (kind === "gate") {
      const mode = /avis|warn/i.test(head) ? "warn" : "block";
      const name = clean(head.replace(/\((avisa|bloqueia)\)|\b(que )?(avisa|bloqueia)\b/gi, "")) || head;
      const g = await this.createGate({ name, mode, trigger: inferGateTrigger(rest), description: tail });
      return { reply: "🚧 Criei o gate '" + g.name + "' (" + (g.mode === "block" ? "Bloqueia" : "Avisa") + ", gatilho " + g.trigger + ").", created: { kind: "gate", item: g } };
    }
    const ids = this.mentionedHarnesses(head);
    const a = await this.createAgent({ name: clean(head) || head, role: tail, harness: ids[0], capabilities: inferCapabilities(tail || head) });
    return { reply: "🤖 Criei o agente '" + a.name + "' no " + a.harness + " (" + a.capabilities.join(", ") + ").", created: { kind: "agent", item: a } };
  }

  /**
   * Records a normal Butler session for an Escritório conversation.
   * No linked project -> the session lives in the general "Sessão geral" project (Butler dataDir only).
   * The harness answer is stored by finishConversationSession; nothing is delegated or edited.
   */
  async openConversationSession(input: { projectId?: string; message: string; preferredHarness?: string | null }): Promise<{ session: Session; project: Project; general: boolean }> {
    const projects = await this.projects.list();
    let project = input.projectId ? projects.find((p) => p.id === input.projectId) : undefined;
    let general = false;
    if (!project) {
      general = true;
      project = projects.find((p) => p.id === GENERAL_PROJECT_ID);
      if (!project) {
        try {
          project = await this.projects.create({ name: "Sessão geral", description: "Sessões do Mordomo sem projeto vinculado." });
        } catch (e) {
          if (!(e instanceof ConflictError)) throw e;
          project = (await this.projects.list()).find((p) => p.id === GENERAL_PROJECT_ID);
        }
        if (!project) throw new ValidationError("não consegui abrir a Sessão geral");
      }
    }
    const enabled = this.registry.list().filter((c) => this.registry.isEnabled(c.id));
    const preferred = input.preferredHarness ? enabled.find((c) => c.id === input.preferredHarness) : undefined;
    const connector = preferred ?? enabled[0] ?? (input.preferredHarness ? this.registry.get(input.preferredHarness) : undefined) ?? this.registry.list()[0];
    if (!connector) throw new ValidationError("nenhum harness disponível para o Mordomo");
    const taskId = shortId();
    let session!: Session;
    await this.projects.mutate(project.id, (p) => {
      const used = new Set(p.sessions.filter((x) => x.status === "running" || x.status === "waiting").map((x) => x.desk));
      let desk = 0;
      while (used.has(desk)) desk++;
      session = {
        id: taskId,
        projectId: p.id,
        harness: connector.id,
        focus: "Conversa",
        task: input.message.trim(),
        capabilities: [],
        branch: "(sessão normal)",
        worktree: "(sem worktree)",
        isolated: false,
        status: "running",
        desk,
        startedAt: now(),
        messages: [{ role: "user", text: input.message.trim(), at: now() }],
        routeReason: general ? "sem projeto vinculado: sessão normal no " + connector.name : "conversa no projeto " + p.name + " via " + connector.name,
        log: ["💬 Mordomo → " + connector.name + " (conversa somente leitura)" + (general ? " · sessão normal, sem projeto vinculado" : "")],
      };
      return { status: "active", sessions: [...p.sessions, session] };
    });
    return { session, project: await this.projects.get(project.id), general };
  }

  async finishConversationSession(session: Session, result: { ok: boolean; text: string }): Promise<Session> {
    const finishedAt = now();
    return this.patchSession(session.projectId, session.id, (cur) => {
      const prev = cur.messages?.length ? cur.messages : [{ role: "user" as const, text: cur.task, at: cur.startedAt }];
      return {
        status: result.ok ? "done" : "error",
        finishedAt,
        log: [...cur.log, (result.ok ? "✅ " : "⚠️ ") + result.text.slice(0, 4000)],
        messages: [...prev, { role: "assistant" as const, text: result.text, at: finishedAt }],
      };
    });
  }

  /** Returns structured conversation history for a Butler session, falling back to log for older sessions. */
  async getSessionHistory(sessionId: string): Promise<SessionHistory> {
    if (!/^[A-Za-z0-9_-]{3,80}$/.test(sessionId)) throw new ValidationError("ID de sessão inválido");
    const { project, session } = await this.findSession(sessionId);
    let messages: SessionMessage[];
    if (session.messages && session.messages.length > 0) {
      messages = session.messages
        .map((m) => (m.role === "user" ? m : { ...m, text: stripWrapperHookLines(m.text) }))
        .filter((m) => m.role === "user" || m.text.length > 0);
    } else {
      messages = [{ role: "user", text: session.task, at: session.startedAt }];
      const replyLogs = session.log.filter((l) => /^(✅|⚠️)\s+/.test(l));
      if (replyLogs.length > 0) {
        for (const l of replyLogs) {
          messages.push({ role: "assistant", text: l.replace(/^(✅|⚠️)\s+/, "").trim(), at: session.finishedAt ?? session.startedAt });
        }
      } else {
        const extra = session.log.filter((l) => !/^(💬|📨)\s+Mordomo\s+→/.test(l));
        if (extra.length > 0) {
          messages.push({ role: "system", text: extra.join("\n"), at: session.finishedAt ?? session.startedAt });
        }
      }
    }
    return {
      id: session.id,
      harness: session.harness,
      origin: "butler",
      title: session.task,
      projectId: project.id,
      projectName: project.name,
      status: session.status,
      startedAt: session.startedAt,
      lastActivityAt: session.finishedAt ?? session.startedAt,
      messages,
      source: session.messages?.length ? "butler-messages" : "butler-log",
    };
  }

  /**
   * True when the Escritório chat message is an explicit action command (create skill/hook/gate/agent,
   * connector, pipe, status, delegate). Anything else is conversation and, in real mode, goes to the Butler.
   */
  async isActionCommand(projectId: string, message: string): Promise<boolean> {
    const msg = message?.trim() ?? "";
    if (!msg) return false;
    if (/^\s*(?:mordomo,?\s*)?(?:rodar|rode|roda|disparar|dispare|iniciar|inicie)\s+(?:o\s+)?pipe(?:line)?\s+/is.test(msg)) return true;
    if (/^\s*(?:mordomo,?\s*)?(?:criar|crie|cria|novo)\s+(?:um\s+)?pipe(?:line)?\s+/is.test(msg)) return true;
    if (/^\s*(?:mordomo,?\s*)?(?:criar|crie|cria|novo|nova)\s+(skill|hook|gate|agente|agent)\s+/is.test(msg)) return true;
    if (/^\s*(?:mordomo,?\s*)?(?:criar|crie|cria|plugar|plugue|pluga|adicionar|adicione|registrar|registre)\s+(?:o\s+|um\s+)?conector\s+/is.test(msg)) return true;
    if (/^\s*(?:mordomo,?\s*)?(?:plugar|plugue|pluga|adicionar|adicione|registrar|registre)\s+(?:o\s+)?(opencode|hermes)\b/is.test(msg)) return true;
    if (/^(status|quem est[aá]|resumo)/i.test(msg) && projectId) return true;
    if (/^\s*(?:mordomo,?\s*)?(delegar|delegue|delega)\b/i.test(msg)) return true;
    return false;
  }

  /** Chat do Mordomo: tiny command language on top of delegate() + creator. */
  async chat(input: { projectId: string; message: string }): Promise<{ reply: string; session?: Session; created?: { kind: string; item: unknown } }> {
    const msg = input.message?.trim() ?? "";
    if (!msg) throw new ValidationError("mensagem vazia");
    const piped = await this.pipes.handleChat(input.projectId, msg);
    if (piped) return { reply: piped.reply, created: piped.created ?? (piped.run ? { kind: "pipe_run", item: piped.run } : undefined) };
    const created = await this.handleCreateCommand(msg);
    if (created) return created;
    if (!input.projectId) {
      return {
        reply:
          "Nenhum projeto cadastrado ainda para delegar tarefas. Cadastre um projeto em Projetos & Conectores, use a aba Frentes & Mordomo para conversar, ou mande comandos globais como 'criar skill ...' ou 'plugar opencode'.",
      };
    }
    const project = await this.projects.get(input.projectId);
    if (/^(status|quem est[aá]|resumo)/i.test(msg)) {
      const active = project.sessions.filter((s) => s.status === "running" || s.status === "waiting");
      return {
        reply: active.length
          ? project.name + ": " + active.map((s) => s.harness + "/" + s.focus + " (" + s.status + ", " + s.branch + ")").join(" · ")
          : project.name + ": nenhum agente ativo.",
      };
    }
    const res = await this.delegate({ projectId: project.id, prompt: msg });
    return {
      reply: "Encaminhei para " + res.route.harness + " [" + res.session.focus + "] — " + res.route.reason + (res.session.isolated ? " · worktree " + res.session.branch : ""),
      session: res.session,
    };
  }

  /* ------------------------- Hooks sync ------------------------- */

  defaultHooksExportDir(): string {
    return path.join(this.brainDir, ".butler-office", "hooks-export");
  }

  /** Translates canonical hooks into each harness' native config (or wrapper manifest). */
  async syncHooks(input: { dir?: string; harnesses?: string[]; dryRun?: boolean } = {}): Promise<{ dir: string; results: HookSyncResult[] }> {
    const dir = path.resolve(input.dir?.trim() || this.defaultHooksExportDir());
    const ids = input.harnesses?.length ? input.harnesses : this.registry.list().map((c) => c.id);
    const hooks = await this.hooks.list();
    const results: HookSyncResult[] = [];
    for (const id of ids) {
      const c = this.registry.get(id);
      if (!c) throw new ValidationError("harness desconhecido: " + id);
      results.push(await c.syncHooks(dir, hooks, { dryRun: input.dryRun }));
    }
    return { dir, results };
  }

  /** Append-only learning log (passes through the secret gate). */
  async logLearning(text: string): Promise<string> {
    await this.checkSecrets(text);
    const line = "- " + now().slice(0, 10) + " — " + text.trim();
    await appendLine(path.join(this.brainDir, "04-Reflexoes", "APRENDIZADOS.md"), line);
    return line;
  }
}
