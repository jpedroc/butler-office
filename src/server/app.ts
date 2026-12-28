import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { CONNECTOR_PRESETS, createDefaultRegistry, isValidHermesSessionId, readHermesSessionHistory, registerDeclarativeConnectors, registerOptionalBuiltins, RoutingError, type ConnectorRegistry } from "../connectors/index.js";
import { HOOK_EVENTS, type Agent, type ButlerMode, type Gate, type Hook, type OfficeStatus, type SecurityStatus, type SkillStatus } from "../shared/types.js";
import type { SessionProvider } from "../connectors/discovery.js";
import { BrainReader } from "./brainReader.js";
import { ButlerService, type ButlerHarnessAdapter } from "./butler.js";
import type { ButlerPersonaConfig, DiscoveryConfig, HarnessesConfig } from "./config.js";
import {
  assertSafeHook,
  clearSessionCookie,
  loadOrCreateToken,
  LoginLimiter,
  PathDeniedError,
  readCookie,
  SESSION_COOKIE,
  securityMiddleware,
  sessionCookie,
  SessionStore,
  tokenMatches,
  type AuthToken,
} from "./security.js";
import { buildBoard, SessionDiscovery, WorkfrontStore } from "./workfronts.js";
import { ForbiddenError, GateBlockedError, OfficeBus } from "./bus.js";
import type { CreatePipeInput } from "./pipes.js";
import { mcpHandler } from "./mcp.js";
import { discover, discoverAndBootstrap } from "../setup/discover.js";
import { ConflictError, NotFoundError, ValidationError, type JsonDirStore } from "./store.js";

export interface AppOptions {
  /** Office Bus state root (projects, agents, hooks, pipes). Real mode: dataDir. Demo/tests: the brain folder. */
  brainDir: string;
  /** "real" never seeds demo data and treats vaultDir as read-only. Default "demo" (legacy/tests). */
  mode?: ButlerMode;
  /** User's second brain, read-only (defaults to brainDir in demo/tests; null = not configured). */
  vaultDir?: string | null;
  /** Writable Butler data (auth token, Frentes, chat history). Default <brainDir>/.butler-office. */
  dataDir?: string;
  /** Explicit token (index.ts passes the loaded one); otherwise loaded/generated in dataDir. */
  auth?: AuthToken;
  /** Configured port: Host headers naming another port are rejected. */
  port?: number;
  bindHost?: string;
  butler?: Partial<ButlerPersonaConfig> & { adapter?: ButlerHarnessAdapter };
  discovery?: DiscoveryConfig;
  /** harnesses: per-harness CLI settings (Hermes path, Butler timeout). */
  harnesses?: HarnessesConfig;
  /** Test injection: per-harness session providers. */
  sessionProviders?: Record<string, SessionProvider>;
  /** Test injection: read-only Hermes session history reader. */
  hermesHistoryReader?: (sessionId: string) => Promise<import("../shared/types.js").SessionHistory>;
  registry?: ConnectorRegistry;
  simulate?: boolean;
  simulatedDelayMs?: number;
  /** Directory with the built web UI (served statically when present). */
  webDir?: string;
  /** Declarative connectors from butler-office.config.yaml ("connectors:"). */
  configConnectors?: unknown[];
  /** Pipes: run stages through their harness and auto-advance (default true). */
  pipeAutoRun?: boolean;
}

type Handler = (req: Request, res: Response) => Promise<unknown>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next);
};

function crudRoutes<T extends { id: string; enabled: boolean; name: string }>(
  router: express.Router,
  base: string,
  store: JsonDirStore<T>,
  validate: (body: Partial<T>, partial: boolean) => void,
) {
  router.get(base, wrap(async (_req, res) => res.json(await store.list())));
  router.get(base + "/:id", wrap(async (req, res) => res.json(await store.get(String(req.params.id)))));
  router.post(
    base,
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as Partial<T>;
      if (!body.name || typeof body.name !== "string") throw new ValidationError("name é obrigatório");
      validate(body, false);
      res.status(201).json(await store.create(body));
    }),
  );
  router.patch(
    base + "/:id",
    wrap(async (req, res) => {
      const body = { ...((req.body ?? {}) as Partial<T>) };
      delete (body as { id?: string }).id;
      validate(body, true);
      res.json(await store.update(String(req.params.id), body));
    }),
  );
  router.post(
    base + "/:id/toggle",
    wrap(async (req, res) => {
      const cur = await store.get(String(req.params.id));
      res.json(await store.update(cur.id, { enabled: !cur.enabled } as Partial<T>));
    }),
  );
  router.delete(
    base + "/:id",
    wrap(async (req, res) => {
      await store.remove(String(req.params.id));
      res.status(204).end();
    }),
  );
}

export function createApp(opts: AppOptions) {
  const registry = opts.registry ?? createDefaultRegistry({ simulate: opts.simulate });
  // first-class optional connectors (Hermes) before zero-code ones, so the real one wins
  registerOptionalBuiltins(registry, { harnesses: opts.harnesses, butlerHarness: opts.butler?.harness, simulate: opts.simulate });
  // zero-code connectors: config first, then <brain>/06-Setup/connectors/*.json
  const declarative = registerDeclarativeConnectors(registry, { brainDir: opts.brainDir, configDefs: opts.configConnectors, simulate: opts.simulate });
  for (const err of declarative.errors) console.warn("[connectors] ignorado: " + err);
  const bus = new OfficeBus(opts.brainDir, registry, { simulatedDelayMs: opts.simulatedDelayMs, simulate: opts.simulate, pipeAutoRun: opts.pipeAutoRun });
  const mode: ButlerMode = opts.mode ?? "demo";
  const dataDir = opts.dataDir ?? path.join(opts.brainDir, ".butler-office");
  const token = opts.auth ?? loadOrCreateToken(dataDir);
  const sessions = new SessionStore();
  const limiter = new LoginLimiter();
  const brain = new BrainReader(opts.vaultDir === undefined ? opts.brainDir : opts.vaultDir);
  const workfronts = new WorkfrontStore(dataDir);
  const discovery = new SessionDiscovery(registry, bus, { mode, config: opts.discovery, providers: opts.sessionProviders });
  const butler = new ButlerService({
    dataDir,
    personaFile: opts.butler?.personaFile,
    personaRoots: brain.root ? [brain.root] : [],
    harness: opts.butler?.harness,
    allowHarnessCall: opts.butler?.allowHarnessCall === true,
    adapter: opts.butler?.adapter,
    ...(opts.butler?.harness && opts.harnesses?.[opts.butler.harness] ? { harnessCli: opts.harnesses[opts.butler.harness] } : {}),
    board: async () => buildBoard(mode, await workfronts.list(), (await discovery.all()).sessions),
  });
  const app = express();
  app.disable("x-powered-by");
  app.locals.butlerAuthToken = token.token;
  // Host/Origin checks for everything, token/cookie for /api/* and /mcp — always on.
  app.use(securityMiddleware({ token: token.token, sessions, port: opts.port }));
  app.use(express.json({ limit: "1mb" }));

  const api = express.Router();
  api.get("/health", (_req, res) => {
    res.json({ ok: true, name: "butler-office", mode });
  });

  // ---------------- Auth (token → HttpOnly cookie) ----------------
  api.post(
    "/auth/login",
    wrap(async (req, res) => {
      if (limiter.blocked()) {
        res.status(429).json({ error: "Muitas tentativas. Espere um minuto." });
        return;
      }
      const given = (req.body as { token?: unknown } | undefined)?.token;
      if (typeof given !== "string" || !tokenMatches(given.trim(), token.token)) {
        limiter.fail();
        res.status(401).json({ error: "Token inválido" });
        return;
      }
      res.setHeader("Set-Cookie", sessionCookie(sessions.create()));
      res.json({ ok: true });
    }),
  );
  api.post("/auth/logout", (req, res) => {
    sessions.delete(readCookie(req, SESSION_COOKIE));
    res.setHeader("Set-Cookie", clearSessionCookie());
    res.json({ ok: true });
  });
  const securityStatus = (method?: string): SecurityStatus => ({
    bindHost: opts.bindHost ?? "127.0.0.1",
    loopbackOnly: true,
    hostCheck: true,
    originCheck: true,
    auth: "token",
    tokenSource: token.source,
    ...(method === "bearer" || method === "cookie" ? { authMethod: method } : {}),
    hookShellBlocked: true,
    autoExecution: false,
  });
  api.get("/auth/session", (req, res) => {
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim();
    res.json({ authenticated: (!!bearer && tokenMatches(bearer, token.token)) || sessions.has(readCookie(req, SESSION_COOKIE)) });
  });
  api.get("/auth/status", (_req, res) => {
    res.json({ authenticated: true, security: securityStatus(res.locals.authMethod as string | undefined) });
  });
  api.get(
    "/status",
    wrap(async (_req, res) => {
      const status: OfficeStatus = {
        mode,
        demoData: mode === "demo",
        brain: { configured: brain.configured, readOnly: mode === "real", ...(brain.configured && brain.root ? { root: path.basename(brain.root) } : {}), ...(brain.reason ? { reason: brain.reason } : {}) },
        dataDir: path.basename(dataDir),
        security: securityStatus(res.locals.authMethod as string | undefined),
      };
      res.json(status);
    }),
  );

  // ---------------- Second brain: read-only, on demand ----------------
  api.get("/brain/tree", (_req, res) => {
    res.json(brain.tree());
  });
  api.get("/brain/note", (req, res) => {
    try {
      const note = brain.note(String(req.query.path ?? ""));
      butler.noteOpened(note);
      res.json(note);
    } catch (e) {
      if (e instanceof PathDeniedError) res.status(e.status).json({ error: e.message });
      else throw e;
    }
  });

  // ---------------- Conversational Butler (read-only) ----------------
  api.get("/butler/status", wrap(async (_req, res) => res.json(await butler.status())));
  api.get("/butler/history", wrap(async (_req, res) => res.json({ messages: await butler.history() })));
  api.post(
    "/butler/chat",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { message?: unknown };
      res.json(await butler.chat(typeof b.message === "string" ? b.message : ""));
    }),
  );

  // ---------------- Frentes de trabalho + discovery ----------------
  const board = async () => buildBoard(mode, await workfronts.list(), (await discovery.all()).sessions);
  api.get("/workfronts", wrap(async (_req, res) => res.json(await workfronts.list())));
  api.get("/workfronts/board", wrap(async (_req, res) => res.json(await board())));
  api.post("/workfronts", wrap(async (req, res) => res.status(201).json(await workfronts.create((req.body ?? {}) as Parameters<WorkfrontStore["create"]>[0]))));
  api.put("/workfronts/:id", wrap(async (req, res) => res.json(await workfronts.update(String(req.params.id), (req.body ?? {}) as Parameters<WorkfrontStore["update"]>[1]))));
  api.delete(
    "/workfronts/:id",
    wrap(async (req, res) => {
      await workfronts.remove(String(req.params.id));
      res.status(204).end();
    }),
  );
  api.post("/workfronts/:id/repos", wrap(async (req, res) => res.json(await workfronts.linkRepo(String(req.params.id), (req.body ?? {}) as { path?: string; label?: string }))));
  api.delete("/workfronts/:id/repos", wrap(async (req, res) => res.json(await workfronts.unlinkRepo(String(req.params.id), String(req.query.path ?? "")))));
  api.post("/workfronts/:id/sessions", wrap(async (req, res) => res.json(await workfronts.linkSession(String(req.params.id), String((req.body as { key?: string } | undefined)?.key ?? "")))));
  api.delete("/workfronts/:id/sessions/:key", wrap(async (req, res) => res.json(await workfronts.unlinkSession(String(req.params.id), String(req.params.key)))));
  api.get("/sessions/discovered", wrap(async (_req, res) => res.json({ mode, ...(await discovery.all()) })));
  api.get("/harnesses/discovery-report", wrap(async (_req, res) => res.json({ mode, harnesses: (await discovery.scan()).reports })));

  // Projects & sessions
  api.get("/projects", wrap(async (_req, res) => res.json(await bus.projects.list())));
  api.get("/projects/:id", wrap(async (req, res) => res.json(await bus.projects.get(String(req.params.id)))));
  api.post(
    "/projects",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { name?: string; description?: string; repoPath?: string };
      res.status(201).json(await bus.projects.create({ name: b.name ?? "", description: b.description, repoPath: b.repoPath }));
    }),
  );
  api.patch(
    "/projects/:id/state",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { expectedVersion?: number; status?: string };
      if (typeof b.expectedVersion !== "number") throw new ValidationError("expectedVersion é obrigatório");
      res.json(await bus.projects.update(String(req.params.id), b.expectedVersion, () => ({ status: b.status ?? "idle" })));
    }),
  );
  api.get(
    "/sessions",
    wrap(async (_req, res) => res.json((await bus.projects.list()).flatMap((p) => p.sessions.map((s) => ({ ...s, projectName: p.name }))))),
  );
  api.get(
    "/sessions/:id/history",
    wrap(async (req, res) => res.json(await bus.getSessionHistory(String(req.params.id ?? "")))),
  );
  api.get(
    "/history/:origin/:harness/:id",
    wrap(async (req, res) => {
      const origin = String(req.params.origin ?? "");
      const harness = String(req.params.harness ?? "").toLowerCase();
      const id = String(req.params.id ?? "");
      if (origin !== "butler" && origin !== "existing") throw new ValidationError("origin deve ser butler ou existing");
      if (!/^[a-z0-9_-]{1,40}$/.test(harness)) throw new ValidationError("harness inválido");
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,99}$/.test(id) || id.includes("..")) throw new ValidationError("ID de sessão inválido");
      if (origin === "butler") {
        res.json(await bus.getSessionHistory(id));
        return;
      }
      if (harness === "hermes") {
        if (!isValidHermesSessionId(id)) throw new ValidationError("ID de sessão Hermes inválido");
        const hist = opts.hermesHistoryReader
          ? await opts.hermesHistoryReader(id)
          : await readHermesSessionHistory(id, opts.harnesses?.hermes);
        res.json(hist);
        return;
      }
      res.json({
        id,
        harness,
        origin: "existing",
        messages: [],
        source: "unsupported",
        note: "Histórico somente leitura ainda não disponível para este harness.",
      });
    }),
  );

  // Delegation
  api.post(
    "/delegate",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { projectId?: string; prompt?: string; capabilities?: string[]; harness?: string; agentId?: string; focus?: string };
      const r = await bus.delegate({ projectId: b.projectId ?? "", prompt: b.prompt ?? "", capabilities: b.capabilities, harness: b.harness, agentId: b.agentId, focus: b.focus });
      r.done.catch(() => undefined);
      res.status(202).json({ session: r.session, route: r.route });
    }),
  );
  api.post(
    "/handoff",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { sessionId?: string; toHarness?: string; note?: string };
      const r = await bus.handoff({ sessionId: b.sessionId ?? "", toHarness: b.toHarness ?? "", note: b.note });
      r.done.catch(() => undefined);
      res.status(202).json({ session: r.session, route: r.route });
    }),
  );
  api.post(
    "/sessions/:id/approve",
    wrap(async (req, res) => {
      const r = await bus.approve(String(req.params.id));
      r.done.catch(() => undefined);
      res.json(r.session);
    }),
  );
  api.post("/sessions/:id/stop", wrap(async (req, res) => res.json(await bus.stop(String(req.params.id)))));
  api.post(
    "/chat",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { projectId?: string; message?: string };
      const projectId = b.projectId ?? "";
      const message = typeof b.message === "string" ? b.message : "";
      // Real mode: the Escritório chat is also a conversation with the Butler (Hermes), unless it is an explicit action command.
      if (mode === "real" && message.trim() && !(await bus.isActionCommand(projectId, message))) {
        const opened = await bus.openConversationSession({ projectId, message, preferredHarness: opts.butler?.harness ?? null });
        let ans;
        try {
          ans = await butler.chat(message);
        } catch (e) {
          await bus.finishConversationSession(opened.session, { ok: false, text: (e as Error).message });
          throw e;
        }
        const harnessReply = ans.harness?.reply?.trim();
        const answer = harnessReply
          ? harnessReply
          : "⚠️ O " + (ans.harness?.id ?? "harness") + " não respondeu: " + (ans.harness?.reason ?? "sem resposta do harness") + ".\n\n" + ans.text;
        const session = await bus.finishConversationSession(opened.session, { ok: !!harnessReply, text: answer });
        const where = opened.general ? "sessão normal (sem projeto vinculado)" : "sessão no projeto " + opened.project.name;
        const reply = answer + "\n\n🗂️ Abri a " + where + " · " + session.harness + " · " + session.id + " · " + (session.status === "done" ? "concluída" : "erro") + ".";
        res.json({ reply, conversation: true, butler: ans, session, general: opened.general });
        return;
      }
      res.json(await bus.chat({ projectId, message }));
    }),
  );

  // Connectors — in real mode, disable connectors whose CLI is not installed on this machine (once per boot)
  let realConnectorsSynced = false;
  api.get(
    "/connectors",
    wrap(async (_req, res) => {
      const healths = await Promise.all(registry.list().map(async (c) => ({ c, health: await c.checkHealth() })));
      if (mode === "real" && !realConnectorsSynced) {
        realConnectorsSynced = true;
        for (const { c, health } of healths) {
          if (health.mode !== "cli") registry.setEnabled(c.id, false);
        }
      }
      const list = healths.map(({ c, health }) => ({ ...registry.info(c.id)!, health }));
      res.json(list);
    }),
  );
  api.get("/connectors/presets", (_req, res) => {
    res.json(CONNECTOR_PRESETS.map((p) => ({ ...p, registered: !!registry.get(p.id) })));
  });
  api.post(
    "/connectors",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const preset = typeof b.preset === "string" ? CONNECTOR_PRESETS.find((p) => p.id === b.preset) : undefined;
      if (typeof b.preset === "string" && !preset) throw new ValidationError("preset desconhecido: " + b.preset);
      const info = await bus.registerConnector(preset ? { ...preset, ...b, preset: undefined } : b);
      res.status(201).json({ ...info, health: await registry.get(info.id)!.checkHealth() });
    }),
  );
  api.delete(
    "/connectors/:id",
    wrap(async (req, res) => {
      await bus.removeConnector(String(req.params.id));
      res.status(204).end();
    }),
  );
  api.post(
    "/connectors/:id/toggle",
    wrap(async (req, res) => {
      const id = String(req.params.id);
      if (!registry.get(id)) throw new NotFoundError("Conector não encontrado: " + id);
      registry.setEnabled(id, !registry.isEnabled(id));
      res.json(registry.info(id));
    }),
  );

  // Agents, hooks, gates
  crudRoutes<Agent>(api, "/agents", bus.agents, (b, partial) => {
    if (b.harness !== undefined && !registry.get(b.harness)) throw new ValidationError("harness desconhecido: " + b.harness);
    if (b.capabilities !== undefined && !Array.isArray(b.capabilities)) throw new ValidationError("capabilities deve ser lista");
    if (!partial && !b.harness) throw new ValidationError("harness é obrigatório");
  });
  crudRoutes<Hook>(api, "/hooks", bus.hooks, (b, partial) => {
    if (b.event !== undefined && !HOOK_EVENTS.includes(b.event)) throw new ValidationError("evento inválido: " + b.event);
    if (!partial && !b.event) throw new ValidationError("event é obrigatório");
    assertSafeHook(b as { action?: unknown; command?: unknown });
    if (b.harnesses !== undefined && b.harnesses !== "all") {
      if (!Array.isArray(b.harnesses) || !b.harnesses.length) throw new ValidationError("harnesses deve ser 'all' ou lista");
      for (const h of b.harnesses) if (!registry.get(h)) throw new ValidationError("harness desconhecido: " + h);
    }
  });
  api.post(
    "/hooks/sync",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { dir?: string; harnesses?: string[]; dryRun?: boolean };
      res.json(await bus.syncHooks({ dir: b.dir, harnesses: b.harnesses, dryRun: b.dryRun }));
    }),
  );
  crudRoutes<Gate>(api, "/gates", bus.gates, (b) => {
    if (b.mode !== undefined && b.mode !== "block" && b.mode !== "warn") throw new ValidationError("mode deve ser block ou warn");
  });

  // Skills
  api.get(
    "/skills",
    wrap(async (req, res) => {
      const status = req.query.status as SkillStatus | undefined;
      if (status && !["draft", "active", "archived"].includes(status)) throw new ValidationError("status inválido");
      res.json(await bus.skills.list(status));
    }),
  );
  api.post(
    "/skills",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { name?: string; description?: string; body?: string };
      res.status(201).json(await bus.createSkill({ name: b.name ?? "", description: b.description, body: b.body, source: "manual" }));
    }),
  );
  api.post("/skills/:id/approve", wrap(async (req, res) => res.json(await bus.skills.setStatus(String(req.params.id), "active"))));
  api.post("/skills/:id/archive", wrap(async (req, res) => res.json(await bus.skills.setStatus(String(req.params.id), "archived"))));
  api.post("/skills/:id/restore", wrap(async (req, res) => res.json(await bus.skills.setStatus(String(req.params.id), "draft"))));

  // Smart Setup
  api.post(
    "/setup/discover",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { projectsDir?: string; brainDir?: string };
      if (!b.projectsDir?.trim()) throw new ValidationError("projectsDir é obrigatório");
      try {
        res.json(await discover({ projectsDir: b.projectsDir, brainDir: b.brainDir?.trim() || opts.brainDir, registry }));
      } catch (e) {
        throw new ValidationError((e as Error).message);
      }
    }),
  );
  api.post(
    "/setup/bootstrap",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { projectsDir?: string; brainDir?: string; harness?: string; ai?: boolean };
      if (!b.projectsDir?.trim()) throw new ValidationError("projectsDir é obrigatório");
      if (b.harness && !registry.get(b.harness)) throw new ValidationError("harness desconhecido: " + b.harness);
      try {
        if (mode === "real" && b.brainDir?.trim()) throw new ValidationError("no modo real o setup só escreve no dataDir do Butler (o segundo cérebro é somente leitura)");
        res.json(await discoverAndBootstrap({ projectsDir: b.projectsDir, brainDir: b.brainDir?.trim() || opts.brainDir, registry, harness: b.harness || undefined, ai: b.ai }));
      } catch (e) {
        if (e instanceof Error && /não encontrada/.test(e.message)) throw new ValidationError(e.message);
        throw e;
      }
    }),
  );

  api.post(
    "/learnings",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { text?: string };
      if (!b.text?.trim()) throw new ValidationError("text é obrigatório");
      res.status(201).json({ line: await bus.logLearning(b.text) });
    }),
  );

  /* ------------------------- Attention, worktrees, conflicts, diffs, metrics ------------------------- */
  api.get("/inbox", wrap(async (_req, res) => res.json(await bus.insights.inbox())));
  api.get("/worktrees", wrap(async (_req, res) => res.json(await bus.worktrees())));
  api.post("/worktrees/cleanup", wrap(async (_req, res) => res.json(await bus.cleanupWorktrees())));
  api.get("/projects/:id/conflicts", wrap(async (req, res) => res.json(await bus.insights.conflicts(String(req.params.id)))));
  api.get("/sessions/:id/diff", wrap(async (req, res) => res.json(await bus.insights.diff(String(req.params.id)))));
  api.post(
    "/sessions/:id/comment",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { file?: string; line?: number; comment?: string };
      res.status(201).json(await bus.comment(String(req.params.id), { file: b.file, line: typeof b.line === "number" ? b.line : undefined, comment: b.comment }));
    }),
  );
  api.get("/metrics", wrap(async (_req, res) => res.json(await bus.insights.metrics())));
  // ⚡ Modo Rápido: one focused session, no multi-harness hand-offs (no token tax)
  api.post(
    "/quick",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { projectId?: string; prompt?: string; harness?: string };
      if (!b.projectId || !b.prompt?.trim()) throw new ValidationError("projectId e prompt são obrigatórios");
      const r = await bus.delegate({ projectId: b.projectId, prompt: b.prompt, harness: b.harness || undefined, focus: "Rápido" });
      res.status(201).json({ mode: "quick", agents: 1, session: r.session, route: r.route });
    }),
  );

  /* ------------------------- Pipes ------------------------- */
  api.get("/pipes", wrap(async (_req, res) => res.json(await bus.pipes.list())));
  api.post(
    "/pipes",
    wrap(async (req, res) => res.status(201).json(await bus.pipes.create((req.body ?? {}) as CreatePipeInput))),
  );
  api.delete(
    "/pipes/:id",
    wrap(async (req, res) => {
      await bus.pipes.remove(String(req.params.id));
      res.status(204).end();
    }),
  );
  api.get(
    "/pipe-runs",
    wrap(async (req, res) => res.json(await bus.pipes.runs({ projectId: typeof req.query.projectId === "string" ? req.query.projectId : undefined }))),
  );
  api.get("/pipe-runs/:id", wrap(async (req, res) => res.json(await bus.pipes.getRun(String(req.params.id)))));
  api.post(
    "/pipe-runs",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { pipeId?: string; projectId?: string; title?: string };
      if (!b.pipeId || !b.projectId) throw new ValidationError("pipeId e projectId são obrigatórios");
      res.status(201).json(await bus.pipes.start({ pipeId: b.pipeId, projectId: b.projectId, title: b.title }));
    }),
  );
  api.post("/pipe-runs/:id/advance", wrap(async (req, res) => res.json(await bus.pipes.advance(String(req.params.id)))));
  api.post(
    "/pipe-runs/:id/approve",
    wrap(async (req, res) => res.json(await bus.pipes.approve(String(req.params.id), { comment: ((req.body ?? {}) as { comment?: string }).comment }))),
  );
  api.post(
    "/pipe-runs/:id/reject",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { feedback?: string; reason?: string; targetStageId?: string };
      res.json(await bus.pipes.reject(String(req.params.id), { feedback: b.feedback ?? b.reason, targetStageId: b.targetStageId || undefined, by: "human" }));
    }),
  );
  // agent-triggered: a reviewer/tester reports findings and the run goes back to onRejectStageId
  api.post(
    "/pipe-runs/:id/stage-fail",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { reason?: string; targetStageId?: string };
      res.json(await bus.pipes.stageFail(String(req.params.id), { reason: b.reason ?? "", targetStageId: b.targetStageId || undefined }));
    }),
  );

  app.use("/api", api);
  const mcp = mcpHandler(bus, { workfronts, discovery, board, butler });
  app.post("/mcp", wrap(async (req, res) => mcp(req, res)));
  app.get("/mcp", (_req, res) => {
    res.status(405).json({ error: "Use POST com JSON-RPC 2.0" });
  });

  if (opts.webDir && existsSync(opts.webDir)) {
    app.use(express.static(opts.webDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith("index.html")) res.setHeader("Cache-Control", "no-store");
      },
    }));
    app.get(/^\/(?!api|mcp).*/, (_req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.sendFile(path.join(opts.webDir!, "index.html"));
    });
  }

  // Errors → HTTP status
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      err instanceof NotFoundError ? 404
      : err instanceof ConflictError ? 409
      : err instanceof GateBlockedError ? 422
      : err instanceof ForbiddenError ? 403
      : err instanceof ValidationError || err instanceof RoutingError ? 400
      : (err as { type?: string }).type === "entity.parse.failed" ? 400
      : 500;
    res.status(status).json({ error: err.message, ...(err instanceof GateBlockedError ? { gate: err.gate.id } : {}) });
  });

  return { app, bus, registry, token, workfronts, discovery, butler, brain };
}
