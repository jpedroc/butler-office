import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { CONNECTOR_PRESETS, createDefaultRegistry, registerDeclarativeConnectors, RoutingError, type ConnectorRegistry } from "../connectors/index.js";
import { HOOK_EVENTS, type Agent, type Gate, type Hook, type SkillStatus } from "../shared/types.js";
import { ForbiddenError, GateBlockedError, OfficeBus } from "./bus.js";
import type { CreatePipeInput } from "./pipes.js";
import { mcpHandler } from "./mcp.js";
import { discover, discoverAndBootstrap } from "../setup/discover.js";
import { ConflictError, NotFoundError, ValidationError, type JsonDirStore } from "./store.js";

export interface AppOptions {
  brainDir: string;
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
  // zero-code connectors: config first, then <brain>/06-Setup/connectors/*.json
  const declarative = registerDeclarativeConnectors(registry, { brainDir: opts.brainDir, configDefs: opts.configConnectors, simulate: opts.simulate });
  for (const err of declarative.errors) console.warn("[connectors] ignorado: " + err);
  const bus = new OfficeBus(opts.brainDir, registry, { simulatedDelayMs: opts.simulatedDelayMs, simulate: opts.simulate, pipeAutoRun: opts.pipeAutoRun });
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  const api = express.Router();
  api.get("/health", (_req, res) => {
    res.json({ ok: true, name: "butler-office", brain: path.basename(opts.brainDir), brainDir: opts.brainDir });
  });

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
      res.json(await bus.chat({ projectId: b.projectId ?? "", message: b.message ?? "" }));
    }),
  );

  // Connectors
  api.get(
    "/connectors",
    wrap(async (_req, res) => {
      const list = await Promise.all(registry.list().map(async (c) => ({ ...registry.info(c.id)!, health: await c.checkHealth() })));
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
  app.post("/mcp", wrap(async (req, res) => mcpHandler(bus)(req, res)));
  app.get("/mcp", (_req, res) => {
    res.status(405).json({ error: "Use POST com JSON-RPC 2.0" });
  });

  if (opts.webDir && existsSync(opts.webDir)) {
    app.use(express.static(opts.webDir));
    app.get(/^\/(?!api|mcp).*/, (_req, res) => res.sendFile(path.join(opts.webDir!, "index.html")));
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

  return { app, bus, registry };
}
