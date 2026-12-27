import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PipeHistoryEntry, PipeRun, PipeRunStage, PipeStage, PipeTemplate, Session } from "../shared/types.js";
import type { OfficeBus } from "./bus.js";
import { JsonDirStore, NotFoundError, slugify, ValidationError } from "./store.js";

export const DEFAULT_MAX_AUTO_LOOPS = 3;
const now = () => new Date().toISOString();
const shortId = () => randomUUID().replace(/-/g, "").slice(0, 8);
const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

export interface PipeStageInput {
  id?: string;
  name?: string;
  harness?: string;
  capability?: string;
  requiresApproval?: boolean;
  instructions?: string;
  approvalTiming?: "before" | "after";
  onRejectStageId?: string;
}

export interface CreatePipeInput {
  id?: string;
  name?: string;
  description?: string;
  stages?: PipeStageInput[];
}

/** Short nameplate label for a stage ("Preparar implantação" → "Preparar"). */
export const stageFocus = (name: string) => (name.length <= 14 ? name : name.split(/\s+/)[0]!.slice(0, 14));

/**
 * Visual development pipelines ("Pipes"): templates live in
 * <brain>/06-Setup/pipes/*.json, runs in <brain>/.butler-office/pipe-runs.json.
 * Every stage is delegated through the Office Bus, so routing (exclusive
 * capabilities), worktree isolation, hooks and gates all apply.
 */
export class PipeService {
  readonly templates: JsonDirStore<PipeTemplate>;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly inflight = new Set<Promise<unknown>>();

  constructor(
    private readonly bus: OfficeBus,
    private readonly opts: { autoRun?: boolean } = {},
  ) {
    this.templates = new JsonDirStore<PipeTemplate>(path.join(bus.brainDir, "06-Setup", "pipes"), (r) => ({
      id: r.id,
      name: r.name ?? r.id,
      description: r.description ?? "",
      stages: (r.stages ?? []).map((s, i) => ({
        id: s.id ?? "etapa-" + (i + 1),
        name: s.name ?? "Etapa " + (i + 1),
        harness: s.harness || "auto",
        capability: s.capability || undefined,
        requiresApproval: s.requiresApproval === true,
        instructions: s.instructions ?? "",
        approvalTiming: s.requiresApproval === true ? (s.approvalTiming === "after" ? "after" : "before") : undefined,
        onRejectStageId: s.onRejectStageId || undefined,
      })),
      enabled: r.enabled ?? true,
    }));
  }

  private get runsFile() {
    return path.join(this.bus.brainDir, ".butler-office", "pipe-runs.json");
  }

  /* ------------------------- templates ------------------------- */

  list(): Promise<PipeTemplate[]> {
    return this.templates.list();
  }

  async create(input: CreatePipeInput): Promise<PipeTemplate> {
    const name = input.name?.trim();
    if (!name) throw new ValidationError("name é obrigatório");
    const stagesIn = input.stages ?? [];
    if (!stagesIn.length) throw new ValidationError("o pipe precisa de pelo menos 1 etapa");
    if (stagesIn.length > 12) throw new ValidationError("no máximo 12 etapas");
    const used = new Set<string>();
    const stages: PipeStage[] = stagesIn.map((s, i) => {
      const sname = s.name?.trim();
      if (!sname) throw new ValidationError("etapa " + (i + 1) + " sem nome");
      const harness = s.harness?.trim() || "auto";
      if (harness !== "auto" && !this.bus.registry.get(harness)) throw new ValidationError("harness desconhecido na etapa " + sname + ": " + harness);
      let id = slugify(s.id || sname) || "etapa-" + (i + 1);
      while (used.has(id)) id += "-" + (i + 1);
      used.add(id);
      const onReject = s.onRejectStageId?.trim() ? slugify(s.onRejectStageId) : undefined;
      if (onReject && !used.has(onReject)) throw new ValidationError("onRejectStageId de " + sname + " precisa apontar para esta etapa ou uma anterior");
      return {
        id,
        name: sname,
        harness,
        capability: s.capability?.trim() || undefined,
        requiresApproval: s.requiresApproval === true,
        approvalTiming: s.requiresApproval === true ? (s.approvalTiming === "after" ? "after" : "before") : undefined,
        onRejectStageId: onReject,
        instructions: s.instructions?.trim() ?? "",
      };
    });
    await this.bus.checkSecrets(name + " " + stages.map((s) => s.instructions).join(" "));
    return this.templates.create({ id: input.id, name, description: input.description?.trim() ?? "", stages, enabled: true });
  }

  async remove(id: string): Promise<void> {
    await this.templates.remove(id);
  }

  /* ------------------------- runs: persistence ------------------------- */

  private async load(): Promise<PipeRun[]> {
    if (!existsSync(this.runsFile)) return [];
    return JSON.parse(await readFile(this.runsFile, "utf8")) as PipeRun[];
  }

  private async save(runs: PipeRun[]): Promise<void> {
    await mkdir(path.dirname(this.runsFile), { recursive: true });
    const tmp = this.runsFile + "." + shortId() + ".tmp";
    await writeFile(tmp, JSON.stringify(runs, null, 2) + "\n");
    await rename(tmp, this.runsFile);
  }

  /** Serialises every read-modify-write of the runs file (in-process). */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async withRun<T>(runId: string, fn: (run: PipeRun) => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const runs = await this.load();
      const run = runs.find((r) => r.id === runId);
      if (!run) throw new NotFoundError("Pipe run não encontrado: " + runId);
      const out = await fn(run);
      run.updatedAt = now();
      await this.save(runs);
      return out;
    });
  }

  async runs(filter: { projectId?: string } = {}): Promise<PipeRun[]> {
    const runs = await this.load();
    return runs.filter((r) => !filter.projectId || r.projectId === filter.projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getRun(id: string): Promise<PipeRun> {
    const run = (await this.load()).find((r) => r.id === id);
    if (!run) throw new NotFoundError("Pipe run não encontrado: " + id);
    return run;
  }

  /** Resolves when every stage session started by this service has finished and been recorded. */
  async settle(): Promise<void> {
    for (let i = 0; i < 200; i++) {
      await this.queue;
      if (!this.inflight.size) {
        await new Promise((r) => setTimeout(r, 0));
        if (!this.inflight.size) return;
      }
      await Promise.allSettled([...this.inflight]);
    }
  }

  /* ------------------------- runs: execution ------------------------- */

  /** Harness + capabilities a stage would use (respects exclusive capabilities). */
  planStage(st: { harness?: string; preferredHarness?: string; capability?: string }): { harness?: string; capabilities: string[] } {
    const reg = this.bus.registry;
    const pref = st.preferredHarness ?? st.harness;
    const preferred = pref && pref !== "auto" && reg.get(pref) ? pref : undefined;
    const caps = st.capability ? [st.capability] : [];
    if (caps.length) {
      try {
        return { harness: reg.route(caps, preferred).connector.id, capabilities: caps };
      } catch (e) {
        if (reg.exclusiveOwner(caps[0]!)) throw new ValidationError((e as Error).message);
      }
    }
    if (preferred) return { harness: preferred, capabilities: [] };
    try {
      return { harness: reg.route(["code_edit"]).connector.id, capabilities: [] };
    } catch {
      return { harness: undefined, capabilities: [] };
    }
  }

  private newRunStages(tpl: PipeTemplate): PipeRunStage[] {
    return tpl.stages.map((s) => ({
      id: s.id,
      name: s.name,
      preferredHarness: s.harness ?? "auto",
      capability: s.capability,
      requiresApproval: s.requiresApproval,
      approvalTiming: s.requiresApproval ? s.approvalTiming ?? "before" : undefined,
      onRejectStageId: s.onRejectStageId,
      instructions: s.instructions,
      status: "pending",
      harness: this.planStage({ harness: s.harness, capability: s.capability }).harness,
      attempts: 0,
      notes: [],
    }));
  }

  async start(input: { pipeId: string; projectId: string; title?: string; autoRun?: boolean; maxAutoLoops?: number }): Promise<PipeRun> {
    const tpl = await this.templates.get(input.pipeId);
    const project = await this.bus.projects.get(input.projectId);
    const title = input.title?.trim() || tpl.name;
    await this.bus.checkSecrets(title);
    const run: PipeRun = {
      id: shortId(),
      pipeId: tpl.id,
      pipeName: tpl.name,
      projectId: project.id,
      title,
      status: "running",
      current: 0,
      stages: this.newRunStages(tpl),
      log: ["▶ pipe " + tpl.name + " iniciado em " + project.name + ": " + title],
      history: [],
      maxAutoLoops: Math.max(0, Math.floor(input.maxAutoLoops ?? DEFAULT_MAX_AUTO_LOOPS)),
      autoLoops: 0,
      createdAt: now(),
      updatedAt: now(),
    };
    await this.exclusive(async () => {
      const runs = await this.load();
      runs.push(run);
      await this.save(runs);
    });
    return this.withRun(run.id, async (r) => {
      await this.launch(r, 0, { approved: false, execute: input.autoRun ?? this.opts.autoRun ?? true });
      return structuredClone(r);
    });
  }

  /** Delegated prompt: stage instructions + the latest feedback injected for it. */
  stagePrompt(run: PipeRun, st: PipeRunStage): string {
    const notes = (st.notes ?? []).slice(-3);
    return (
      "[Pipe " + run.pipeName + " · " + run.title + "] " + st.name + (st.instructions ? ": " + st.instructions : "") +
      (notes.length ? "\nFeedback a considerar:\n" + notes.map((n) => "- " + n).join("\n") : "")
    );
  }

  private resetStage(st: PipeRunStage) {
    st.status = "pending";
    st.sessionId = undefined;
    st.startedAt = undefined;
    st.finishedAt = undefined;
    st.outputSummary = undefined;
    st.guardPaused = undefined;
  }

  /** Starts stage i (or parks it at its human gate). Must run inside withRun. */
  private async launch(run: PipeRun, i: number, o: { approved: boolean; execute: boolean }): Promise<void> {
    const st = run.stages[i];
    if (!st) {
      run.current = Math.max(0, run.stages.length - 1);
      run.status = "done";
      run.log.push("🏁 pipe concluído");
      return;
    }
    run.current = i;
    st.guardPaused = undefined;
    if (st.requiresApproval && (st.approvalTiming ?? "before") === "before" && !o.approved) {
      st.status = "waiting_approval";
      st.sessionId = undefined;
      run.status = "waiting_approval";
      run.log.push("🔒 " + st.name + " aguardando aprovação humana");
      return;
    }
    const plan = this.planStage(st);
    const res = await this.bus.delegate({
      projectId: run.projectId,
      prompt: this.stagePrompt(run, st),
      capabilities: plan.capabilities,
      harness: plan.harness,
      focus: stageFocus(st.name),
      run: o.execute,
    });
    st.attempts += 1;
    st.sessionId = res.session.id;
    st.harness = res.route.harness;
    st.startedAt = now();
    st.finishedAt = undefined;
    st.outputSummary = undefined;
    st.status = "running";
    run.status = "running";
    run.log.push("⚙️ " + st.name + " → " + res.route.harness + " (sessão " + res.session.id + ")");
    let done = res.done;
    if (res.session.status === "waiting") {
      if (o.approved) {
        done = (await this.bus.approve(res.session.id)).done;
      } else {
        // a bus gate (e.g. merge/deploy) held the session: surface it as a pipe gate
        st.status = "waiting_approval";
        run.status = "waiting_approval";
        run.log.push("🔒 " + st.name + " retida por gate do Mordomo");
        return;
      }
    }
    if (o.execute) this.track(run.id, i, res.session.id, done);
  }

  private track(runId: string, i: number, sessionId: string, done: Promise<Session>) {
    const p = done
      .then((session) => this.onFinished(runId, i, sessionId, session.status === "error" ? "error" : "done", session.log))
      .catch((e: Error) => this.onFinished(runId, i, sessionId, "error", ["❌ " + e.message]))
      .finally(() => this.inflight.delete(p));
    this.inflight.add(p);
  }

  private async onFinished(runId: string, i: number, sessionId: string, outcome: "done" | "error", log: string[]): Promise<void> {
    await this.withRun(runId, async (run) => {
      const st = run.stages[i];
      if (!st || st.sessionId !== sessionId || st.status !== "running" || run.current !== i) return;
      st.finishedAt = now();
      const meaningful = log.filter((l) => !/^🪝|^\[hook|^📨/.test(l));
      st.outputSummary = (meaningful[meaningful.length - 1] ?? "concluída").slice(0, 180);
      if (outcome === "error") {
        st.status = "rejected";
        run.status = "rejected";
        run.log.push("❌ " + st.name + " falhou — use Avançar para tentar de novo");
        return;
      }
      if (st.requiresApproval && st.approvalTiming === "after") {
        // the stage produced its output (e.g. the plan): a human validates it before moving on
        st.status = "waiting_approval";
        run.status = "waiting_approval";
        run.log.push("🔒 " + st.name + " pronta — aguardando sua validação");
        return;
      }
      st.status = "done";
      run.log.push("✅ " + st.name + " concluída");
      await this.launch(run, i + 1, { approved: false, execute: true });
    });
  }

  private async stopSession(sessionId?: string) {
    if (!sessionId) return;
    try {
      const { session } = await this.bus.findSession(sessionId);
      if (session.status === "running" || session.status === "waiting") await this.bus.stop(sessionId);
    } catch {
      /* session already gone */
    }
  }

  private async completeAndNext(run: PipeRun, i: number, summary: string, execute: boolean) {
    const st = run.stages[i]!;
    await this.stopSession(st.sessionId);
    st.status = "done";
    st.guardPaused = undefined;
    st.finishedAt = now();
    st.outputSummary = st.outputSummary ?? summary;
    await this.launch(run, i + 1, { approved: false, execute });
  }

  /** Finishes the current stage (if running) and starts the next one. */
  async advance(runId: string, opts: { autoRun?: boolean } = {}): Promise<PipeRun> {
    const execute = opts.autoRun ?? this.opts.autoRun ?? true;
    return this.withRun(runId, async (run) => {
      if (run.status === "done") throw new ValidationError("Pipe já concluído");
      const i = run.current;
      const st = run.stages[i]!;
      if (st.status === "waiting_approval") throw new ValidationError("Etapa " + st.name + " aguarda aprovação humana — use Aprovar e continuar");
      if (st.status === "running") {
        run.log.push("⏭ " + st.name + " avançada manualmente");
        await this.completeAndNext(run, i, "Avançada manualmente", execute);
      } else {
        await this.launch(run, i, { approved: false, execute });
      }
      return structuredClone(run);
    });
  }

  /** Human approval of the waiting stage (optional comment goes to the next stage as context). */
  async approve(runId: string, opts: { autoRun?: boolean; comment?: string } = {}): Promise<PipeRun> {
    const execute = opts.autoRun ?? this.opts.autoRun ?? true;
    const comment = opts.comment?.trim();
    if (comment) await this.bus.checkSecrets(comment);
    return this.withRun(runId, async (run) => {
      const i = run.current;
      const st = run.stages[i];
      if (!st || st.status !== "waiting_approval") throw new ValidationError("Nenhuma etapa aguardando aprovação");
      run.log.push("✅ " + st.name + " aprovada por humano" + (comment ? ": " + comment : ""));
      run.warning = undefined;
      run.autoLoops = 0;
      const next = run.stages[i + 1];
      const validatesOutput = st.guardPaused || (st.approvalTiming === "after" && !!st.finishedAt);
      if (comment) {
        // context for whoever runs next (or for this stage when it is about to run)
        const target = validatesOutput ? next ?? st : st;
        target.notes = [...(target.notes ?? []), "Comentário na aprovação de " + st.name + ": " + comment];
        run.history.push({ kind: "comment", fromStageId: st.id, toStageId: target.id, by: "human", feedback: comment, at: now() });
      }
      if (validatesOutput) {
        await this.completeAndNext(run, i, "Aprovada", execute);
      } else if (st.sessionId) {
        const { done, session } = await this.bus.approve(st.sessionId);
        st.status = "running";
        st.startedAt = now();
        run.status = "running";
        if (execute) this.track(run.id, i, session.id, done);
      } else {
        await this.launch(run, i, { approved: true, execute });
      }
      return structuredClone(run);
    });
  }

  /**
   * Sends the run back with feedback. targetStageId may be the current stage (redo),
   * any earlier stage, or omitted (stage.onRejectStageId, else the previous stage).
   * by "agent" counts towards maxAutoLoops; past the limit the run pauses for a human.
   */
  async reject(
    runId: string,
    input: { feedback?: string; targetStageId?: string; by?: "human" | "agent" } = {},
    opts: { autoRun?: boolean } = {},
  ): Promise<PipeRun> {
    const execute = opts.autoRun ?? this.opts.autoRun ?? true;
    const by = input.by ?? "human";
    const feedback = input.feedback?.trim() ?? "";
    if (by === "agent" && !feedback) throw new ValidationError("reason é obrigatório: diga o que precisa ser ajustado");
    if (feedback) await this.bus.checkSecrets(feedback);
    return this.withRun(runId, async (run) => {
      if (run.status === "done") throw new ValidationError("Pipe já concluído");
      const i = run.current;
      const st = run.stages[i]!;
      if (st.status === "pending" || st.status === "done") throw new ValidationError("Nada para rejeitar nesta etapa");
      let t: number;
      if (input.targetStageId) {
        t = run.stages.findIndex((s) => s.id === input.targetStageId);
        if (t < 0) throw new ValidationError("Etapa de destino desconhecida: " + input.targetStageId);
        if (t > i) throw new ValidationError("O destino precisa ser esta etapa ou uma anterior");
      } else {
        const byRule = st.onRejectStageId ? run.stages.findIndex((s) => s.id === st.onRejectStageId) : -1;
        t = byRule >= 0 && byRule <= i ? byRule : Math.max(0, i - 1);
      }
      const target = run.stages[t]!;

      if (by === "agent") {
        run.autoLoops += 1;
        if (run.autoLoops > run.maxAutoLoops) {
          await this.stopSession(st.sessionId);
          st.status = "waiting_approval";
          st.guardPaused = true;
          st.outputSummary = "Problemas: " + feedback.slice(0, 160);
          run.status = "waiting_approval";
          run.warning =
            "⚠️ Limite de " + run.maxAutoLoops + " voltas automáticas atingido em " + st.name + ". Decida: aprovar assim mesmo ou pedir ajuste com feedback.";
          run.log.push(run.warning);
          return structuredClone(run);
        }
      } else {
        run.autoLoops = 0;
        run.warning = undefined;
      }

      await this.stopSession(st.sessionId);
      for (let k = t; k < run.stages.length; k++) if (k > t) this.resetStage(run.stages[k]!);
      if (feedback) target.notes = [...(target.notes ?? []), "Ajuste pedido em " + st.name + " (" + (by === "human" ? "humano" : "agente") + "): " + feedback];
      run.history.push({ kind: "rollback", fromStageId: st.id, toStageId: target.id, by, feedback, at: now() });
      run.log.push("↩️ " + st.name + " → " + target.name + (feedback ? ": " + feedback : "") + (by === "agent" ? " (agente)" : ""));
      this.resetStage(target);
      // a human chose where to go: that choice also counts as approval to run a "before" gate (except deploy-like redo of the same gate)
      await this.launch(run, t, { approved: by === "human" && t !== i, execute });
      return structuredClone(run);
    });
  }

  /** Agent-reported failure (e.g. Revisar/Testar found issues): routes to onRejectStageId with the findings. */
  stageFail(runId: string, input: { reason: string; targetStageId?: string }, opts: { autoRun?: boolean } = {}): Promise<PipeRun> {
    return this.reject(runId, { feedback: input.reason, targetStageId: input.targetStageId, by: "agent" }, opts);
  }

  /* ------------------------- Butler Chat ------------------------- */

  async findTemplate(text: string): Promise<PipeTemplate | undefined> {
    const t = norm(text);
    const all = await this.list();
    return (
      all.find((p) => t.includes(norm(p.name)) || t.includes(p.id)) ??
      all.find((p) => p.id.split("-").some((w) => w.length > 3 && new RegExp("\\b" + w).test(t)))
    );
  }

  /** "rodar pipe hotfix: erro no login" · "criar pipe Nome: Etapa @claude, Etapa 2 @codex, Implantar @copilot gate". */
  async handleChat(projectId: string, message: string): Promise<{ reply: string; run?: PipeRun; created?: { kind: string; item: unknown } } | null> {
    const runM = /^\s*(?:mordomo,?\s*)?(?:rodar|rode|roda|disparar|dispare|iniciar|inicie)\s+(?:o\s+)?pipe(?:line)?\s+(.+)$/is.exec(message);
    if (runM) {
      const rest = runM[1]!.trim();
      const [head, ...tail] = rest.split(/:|\s+(?:para|pra)\s+|\s+-\s+/i);
      const tpl = (await this.findTemplate(head ?? rest)) ?? (await this.findTemplate(rest));
      if (!tpl) throw new ValidationError("Não achei esse pipe. Disponíveis: " + (await this.list()).map((p) => p.name).join(", "));
      const title = tail.join(" ").trim() || tpl.name;
      const run = await this.start({ pipeId: tpl.id, projectId, title });
      const st = run.stages[run.current]!;
      return {
        reply: "▶ Rodando o pipe '" + tpl.name + "' (" + run.stages.length + " etapas) para '" + title + "'. Etapa atual: " + st.name + " → " + (st.harness ?? "auto") + ". Acompanhe na aba Pipes.",
        run,
      };
    }
    const createM = /^\s*(?:mordomo,?\s*)?(?:criar|crie|cria|novo)\s+(?:um\s+)?pipe(?:line)?\s+(.+)$/is.exec(message);
    if (createM) {
      const rest = createM[1]!.trim();
      const idx = rest.indexOf(":");
      const name = (idx >= 0 ? rest.slice(0, idx) : rest).trim();
      const body = idx >= 0 ? rest.slice(idx + 1) : "";
      const ids = this.bus.registry.list().map((c) => c.id);
      const parts = body.split(/,|→|->|>|;/).map((s) => s.trim()).filter(Boolean);
      const stages: PipeStageInput[] = (parts.length ? parts : ["Codar @auto", "Revisar @auto"]).map((raw) => {
        const harness = /@([a-z0-9-]+)/i.exec(raw)?.[1]?.toLowerCase() ?? /\(([a-z0-9-]+)\)/i.exec(raw)?.[1]?.toLowerCase() ?? ids.find((id) => new RegExp("\\b" + id + "\\b", "i").test(raw));
        const gate = /\bgate\b|aprova|🔒/i.test(raw);
        const sname = raw.replace(/@[a-z0-9-]+|\([a-z0-9-]+\)|🔒|\b(com\s+)?gate(\s+humano)?\b|\b(com\s+)?aprova[cç][aã]o(\s+humana)?\b/gi, "").replace(/\s+/g, " ").trim();
        return { name: sname || raw, harness: harness && (harness === "auto" || ids.includes(harness)) ? harness : "auto", requiresApproval: gate };
      });
      const tpl = await this.create({ name, stages });
      return {
        reply: "🧪 Criei o pipe '" + tpl.name + "': " + tpl.stages.map((s) => s.name + (s.requiresApproval ? " 🔒" : "")).join(" → ") + ". Rode com 'rodar pipe " + tpl.name + ": <tarefa>'.",
        created: { kind: "pipe", item: tpl },
      };
    }
    return null;
  }

  /* ------------------------- Demo seed ------------------------- */

  /** Seeds believable runs (once) without executing harnesses. */
  async seedDemo(): Promise<void> {
    if (existsSync(this.runsFile)) return;
    const projects = new Set((await this.bus.projects.list()).map((p) => p.id));
    const tpls = new Set((await this.list()).map((t) => t.id));
    const seed = async (
      pipeId: string,
      projectId: string,
      title: string,
      summaries: string[],
      age: number,
      extra: { history?: Array<Omit<PipeHistoryEntry, "at"> & { ago: number }>; attempts?: Record<string, number>; notes?: Record<string, string[]> } = {},
    ) => {
      if (!projects.has(projectId) || !tpls.has(pipeId)) return;
      const tpl = await this.templates.get(pipeId);
      const t0 = Date.now() - age * 60_000;
      const at = (m: number) => new Date(t0 + m * 60_000).toISOString();
      const stages = this.newRunStages(tpl).map((s, i) => ({
        ...s,
        status: (i < summaries.length ? "done" : "pending") as PipeRunStage["status"],
        startedAt: i < summaries.length ? at(i * 9) : undefined,
        finishedAt: i < summaries.length ? at(i * 9 + 7) : undefined,
        outputSummary: summaries[i],
        attempts: i < summaries.length ? extra.attempts?.[s.id] ?? 1 : extra.attempts?.[s.id] ?? 0,
        notes: extra.notes?.[s.id] ?? [],
      }));
      const run: PipeRun = {
        id: shortId(),
        pipeId,
        pipeName: tpl.name,
        projectId,
        title,
        status: "running",
        current: 0,
        stages,
        log: ["▶ pipe " + tpl.name + " iniciado: " + title, ...summaries.map((_, i) => "✅ " + tpl.stages[i]!.name + " concluída")],
        history: (extra.history ?? []).map(({ ago, ...h }) => ({ ...h, at: new Date(Date.now() - ago * 60_000).toISOString() })),
        maxAutoLoops: DEFAULT_MAX_AUTO_LOOPS,
        autoLoops: (extra.history ?? []).filter((h) => h.by === "agent").length,
        createdAt: at(0),
        updatedAt: at(summaries.length * 9),
      };
      await this.exclusive(async () => {
        const runs = await this.load();
        runs.push(run);
        await this.save(runs);
      });
      await this.withRun(run.id, (r) => this.launch(r, summaries.length, { approved: false, execute: false }));
    };
    await this.exclusive(() => this.save([]));
    await seed("entrega-completa", "infra-demo", "Pipeline de CI v1.2", [
      "Plano: 3 jobs (lint, test, build) + cache de dependências",
      "ADR 004 registrada na nota do projeto",
      "Workflow de CI criado com cache e matriz de Node",
      "Smoke test verde em 2 dispositivos",
      "Review aprovado: 2 sugestões aplicadas",
      "Rollback documentado e variáveis conferidas",
      "Deploy aprovado e publicado",
    ], 300);
    await seed("hotfix-incidente", "site-demo", "Erro 500 no formulário de contato", [
      "Causa raiz: timeout no serviço de e-mail sem retry",
      "Retry com backoff + mensagem amigável ao usuário",
      "Formulário validado no emulador e regressão ok",
    ], 40);
    await seed(
      "entrega-completa",
      "app-delivery-demo",
      "Checkout mobile v2",
      [
        "Plano em 4 passos: carrinho, frete, pagamento, confirmação (validado por você)",
        "Fluxo do checkout documentado com critérios de aceite",
        "Telas, endpoint POST /pedidos e tratamento de pagamento recusado",
        "Smoke test do checkout passou no emulador Android",
      ],
      70,
      {
        attempts: { codar: 3, testar: 2 },
        notes: {
          codar: [
            "Ajuste pedido em Testar (agente): botão Pagar some no Android 10 com teclado aberto",
            "Ajuste pedido em Revisar (humano): Faltou validar erro de pagamento recusado",
          ],
        },
        history: [
          { kind: "comment", fromStageId: "planejar", toStageId: "documentar", by: "human", feedback: "Plano ok — incluir Pix como forma de pagamento", ago: 62 },
          { kind: "rollback", fromStageId: "testar", toStageId: "codar", by: "agent", feedback: "Botão Pagar some no Android 10 com teclado aberto", ago: 41 },
          { kind: "rollback", fromStageId: "revisar", toStageId: "codar", by: "human", feedback: "Faltou validar erro de pagamento recusado", ago: 22 },
        ],
      },
    );
  }
}
