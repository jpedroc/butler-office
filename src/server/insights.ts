import { existsSync } from "node:fs";
import path from "node:path";
import type {
  DiffLine,
  FileConflict,
  FileDiff,
  InboxItem,
  PipeUsage,
  Project,
  Session,
  SessionDiff,
  UsageMetrics,
} from "../shared/types.js";
import type { OfficeBus } from "./bus.js";
import { gitChangedFiles, gitUnifiedDiff, isWriter } from "./worktree.js";

export const isActiveSession = (s: Session) => s.status === "running" || s.status === "waiting";

/* ------------------------- sample metadata (demo / simulation) ------------------------- */

const FILE_RULES: Array<[RegExp, string[]]> = [
  [/checkout|pagamento|carrinho|pix/i, ["src/checkout/CheckoutScreen.tsx", "src/checkout/payment.ts"]],
  [/pedido|endpoint|\bapi\b/i, ["src/api/pedidos.ts", "src/api/routes.ts"]],
  [/contato|formul[aá]rio|e-?mail/i, ["src/lib/email.ts", "src/api/contato.ts"]],
  [/layout|home|front|tela|css/i, ["src/pages/Home.tsx", "src/styles/home.css"]],
  [/alerta|painel|obs|monitor/i, ["src/observability/alerts.ts", "src/lib/email.ts"]],
  [/pipeline|\bci\b/i, [".github/workflows/ci.yml"]],
  [/deploy|release|implant/i, ["deploy/release.yml", ".github/workflows/ci.yml"]],
  [/doc|adr|readme/i, ["docs/README.md"]],
  [/emulador|smoke|teste|test/i, ["e2e/smoke.spec.ts"]],
];

/** Plausible files a simulated session edits (readers touch nothing). */
export function sampleTouchedFiles(s: { focus: string; task: string; capabilities: string[] }): string[] {
  if (!isWriter(s.capabilities)) return [];
  const text = s.focus + " " + s.task;
  const files = new Set<string>();
  for (const [re, list] of FILE_RULES) if (re.test(text)) list.forEach((f) => files.add(f));
  if (!files.size) files.add("src/" + (s.focus || "tarefa").toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-") + ".ts");
  return [...files].slice(0, 3);
}

/** Sample unified diff for a demo/simulated session (deterministic per file). */
export function sampleUnifiedDiff(s: Session): string {
  const files = s.touchedFiles ?? sampleTouchedFiles(s);
  const task = s.task.replace(/\s+/g, " ").slice(0, 70);
  return files
    .map((f) => {
      const ext = path.extname(f);
      const c = ext === ".yml" || ext === ".md" ? "#" : "//";
      let body: string[];
      if (ext === ".tsx") {
        body = [
          " import { useState } from \"react\";",
          "-export function Screen({ total }: { total: number }) {",
          "+export function Screen({ total, onError }: { total: number; onError: (msg: string) => void }) {",
          "   const [loading, setLoading] = useState(false);",
          "+  // " + task,
          "+  if (total <= 0) onError(\"Carrinho vazio\");",
          "   return <Button disabled={loading}>Pagar</Button>;",
        ];
      } else if (ext === ".ts") {
        body = [
          " export async function handler(req: Request) {",
          "-  const result = await service.send(req.body);",
          "+  " + c + " " + task,
          "+  const result = await retry(() => service.send(req.body), { attempts: 3, backoffMs: 250 });",
          "+  if (!result.ok) throw new HttpError(502, \"Serviço indisponível, tente de novo\");",
          "   return result;",
          " }",
        ];
      } else if (ext === ".yml") {
        body = ["   steps:", "     - uses: actions/checkout@v4", "-    - run: npm test", "+    - run: npm ci", "+    - run: npm test -- --coverage", "+    " + c + " " + task];
      } else {
        body = [" ## Visão geral", "-TODO", "+" + task, "+", "+- Critérios de aceite revisados"];
      }
      const dels = body.filter((l) => l.startsWith("-")).length;
      const adds = body.filter((l) => l.startsWith("+")).length;
      const ctx = body.length - dels - adds;
      return [
        "diff --git a/" + f + " b/" + f,
        "--- a/" + f,
        "+++ b/" + f,
        "@@ -10," + (ctx + dels) + " +10," + (ctx + adds) + " @@",
        ...body,
      ].join("\n");
    })
    .join("\n");
}

/** Parses "git diff" output into files → hunks → lines (with line numbers). */
export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | undefined;
  let hunk: { header: string; lines: DiffLine[] } | undefined;
  let oldNo = 0;
  let newNo = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = / b\/(.+)$/.exec(line);
      cur = { path: m?.[1] ?? line.slice(11), status: "modified", additions: 0, deletions: 0, hunks: [] };
      files.push(cur);
      hunk = undefined;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("new file")) cur.status = "added";
    else if (line.startsWith("deleted file")) cur.status = "deleted";
    else if (line.startsWith("--- ") && !hunk) {
      if (line === "--- /dev/null") cur.status = "added";
    } else if (line.startsWith("+++ ") && !hunk) {
      if (line === "+++ /dev/null") cur.status = "deleted";
      else if (line.startsWith("+++ b/")) cur.path = line.slice(6);
    } else if (line.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      oldNo = Number(m?.[1] ?? 1);
      newNo = Number(m?.[2] ?? 1);
      hunk = { header: line, lines: [] };
      cur.hunks.push(hunk);
    } else if (hunk) {
      if (line.startsWith("+")) {
        hunk.lines.push({ type: "add", text: line.slice(1), newLine: newNo++ });
        cur.additions++;
      } else if (line.startsWith("-")) {
        hunk.lines.push({ type: "del", text: line.slice(1), oldLine: oldNo++ });
        cur.deletions++;
      } else if (line.startsWith(" ") || line === "") {
        if (line === "" ) continue;
        hunk.lines.push({ type: "ctx", text: line.slice(1), oldLine: oldNo++, newLine: newNo++ });
      }
    }
  }
  return files;
}

/* ------------------------- token / time estimates ------------------------- */

/** Rough context reload cost of switching to another harness. */
export const HARNESS_SWITCH_TOKENS = 1800;
export const DAILY_TOKEN_BUDGET = Number(process.env.BUTLER_DAILY_TOKENS ?? 250_000);

export function sessionDurationMs(s: Session, nowMs = Date.now()): number {
  const start = Date.parse(s.startedAt);
  const end = s.finishedAt ? Date.parse(s.finishedAt) : isActiveSession(s) ? nowMs : start;
  return Math.max(0, end - start);
}

/** Estimated tokens: context load + prompt/log text + time spent working (capped). */
export function estimateTokens(s: Session, nowMs = Date.now()): number {
  const chars = s.task.length + s.log.join("\n").length + (s.comments ?? []).reduce((n, c) => n + c.comment.length, 0);
  const minutes = Math.min(90, sessionDurationMs(s, nowMs) / 60_000);
  return Math.round(HARNESS_SWITCH_TOKENS + chars / 3.5 + minutes * 450);
}

/* ------------------------- service ------------------------- */

/**
 * Read-side insights over the Office Bus: conflicts between parallel sessions,
 * session diffs, the attention inbox and usage metrics.
 */
export class InsightService {
  constructor(private readonly bus: OfficeBus) {}

  private hasRepo(p: Project) {
    return !!p.repoPath && existsSync(path.join(p.repoPath, ".git"));
  }

  private cwdFor(p: Project, s: Session): string | undefined {
    if (!this.hasRepo(p)) return undefined;
    if (s.isolated && !s.worktreeCleaned && existsSync(s.worktree)) return s.worktree;
    if (!s.isolated) return p.repoPath;
    return undefined;
  }

  /** Files a session changed: real git in a local repo, touchedFiles metadata otherwise. */
  async filesFor(p: Project, s: Session): Promise<string[]> {
    const cwd = this.cwdFor(p, s);
    if (cwd) return gitChangedFiles(cwd, s.isolated ? s.baseRef : undefined);
    return s.touchedFiles ?? [];
  }

  async conflicts(projectId: string): Promise<FileConflict[]> {
    const p = await this.bus.projects.get(projectId);
    const active = p.sessions.filter((s) => isActiveSession(s) && isWriter(s.capabilities));
    const byFile = new Map<string, Session[]>();
    for (const s of active) for (const f of await this.filesFor(p, s)) byFile.set(f, [...(byFile.get(f) ?? []), s]);
    return [...byFile.entries()]
      .filter(([, list]) => new Set(list.map((s) => s.id)).size >= 2)
      .map(([file, list]) => ({ file, sessions: list.map((s) => ({ id: s.id, harness: s.harness, focus: s.focus })) }))
      .sort((a, b) => a.file.localeCompare(b.file));
  }

  async diff(sessionId: string): Promise<SessionDiff> {
    const { project, session } = await this.bus.findSession(sessionId);
    const cwd = this.cwdFor(project, session);
    if (cwd) return { sessionId, mode: "git", files: parseUnifiedDiff(await gitUnifiedDiff(cwd, session.isolated ? session.baseRef : undefined)) };
    return { sessionId, mode: "sample", files: parseUnifiedDiff(sampleUnifiedDiff(session)) };
  }

  /** Everything waiting on a human, across all projects. */
  async inbox(): Promise<{ count: number; items: InboxItem[] }> {
    const projects = await this.bus.projects.list();
    const name = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
    const items: InboxItem[] = [];
    const pipeSessions = new Set<string>();
    for (const run of await this.bus.pipes.runs()) {
      if (run.status !== "waiting_approval") continue;
      const st = run.stages[run.current];
      if (!st || st.status !== "waiting_approval") continue;
      if (st.sessionId) pipeSessions.add(st.sessionId);
      const pos = run.current + 1 + "/" + run.stages.length;
      if (st.guardPaused || run.warning) {
        items.push({
          id: "loop:" + run.id,
          kind: "loop_warning",
          projectId: run.projectId,
          projectName: name(run.projectId),
          title: "Limite de voltas automáticas · " + st.name,
          detail: run.warning ?? "O pipe voltou muitas vezes sozinho e precisa da sua decisão.",
          harness: st.harness,
          runId: run.id,
          stageId: st.id,
          at: run.updatedAt,
        });
      } else {
        const validating = st.approvalTiming === "after" && !!st.finishedAt;
        items.push({
          id: "pipe:" + run.id,
          kind: "pipe_gate",
          projectId: run.projectId,
          projectName: name(run.projectId),
          title: run.title + " · " + pos + " " + st.name,
          detail: (validating ? "Valide o resultado de " : "Aprovar para rodar ") + st.name + " (" + run.pipeName + ")" + (st.outputSummary ? " — " + st.outputSummary : ""),
          harness: st.harness,
          runId: run.id,
          stageId: st.id,
          at: run.updatedAt,
        });
      }
    }
    for (const p of projects) {
      for (const s of p.sessions) {
        if (s.status !== "waiting" || pipeSessions.has(s.id)) continue;
        items.push({
          id: "session:" + s.id,
          kind: "session_gate",
          projectId: p.id,
          projectName: p.name,
          title: s.focus + " · " + s.harness + " aguardando aprovação",
          detail: s.task.slice(0, 140),
          harness: s.harness,
          sessionId: s.id,
          at: s.startedAt,
        });
      }
      for (const c of await this.conflicts(p.id)) {
        items.push({
          id: "conflict:" + p.id + ":" + c.file,
          kind: "conflict",
          projectId: p.id,
          projectName: p.name,
          title: "⚠ Conflito em " + c.file,
          detail: c.sessions.map((s) => s.focus + " (" + s.harness + ")").join(" × ") + " mexem no mesmo arquivo",
          file: c.file,
          sessionIds: c.sessions.map((s) => s.id),
        });
      }
    }
    return { count: items.length, items };
  }

  async metrics(): Promise<UsageMetrics> {
    const nowMs = Date.now();
    const projects = await this.bus.projects.list();
    const sessions = projects.flatMap((p) => p.sessions);
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const usage = sessions.map((s) => ({
      id: s.id,
      projectId: s.projectId,
      harness: s.harness,
      focus: s.focus,
      durationMs: sessionDurationMs(s, nowMs),
      estimatedTokens: estimateTokens(s, nowMs),
    }));
    const harnesses = this.bus.registry.list().map((c) => {
      const mine = usage.filter((u) => u.harness === c.id);
      const tokens = mine.reduce((n, u) => n + u.estimatedTokens, 0);
      return {
        id: c.id,
        name: c.name,
        sessions: mine.length,
        active: sessions.filter((s) => s.harness === c.id && isActiveSession(s)).length,
        estimatedTokens: tokens,
        durationMs: mine.reduce((n, u) => n + u.durationMs, 0),
        quotaPct: Math.min(1, tokens / DAILY_TOKEN_BUDGET),
      };
    });
    const pipes: PipeUsage[] = (await this.bus.pipes.runs()).map((run) => {
      const ran = run.stages.filter((st) => st.status !== "pending" && st.harness);
      let switches = 0;
      for (let i = 1; i < ran.length; i++) if (ran[i]!.harness !== ran[i - 1]!.harness) switches++;
      let tokens = 0;
      let duration = 0;
      for (const st of ran) {
        const s = st.sessionId ? byId.get(st.sessionId) : undefined;
        if (s) {
          tokens += estimateTokens(s, nowMs);
          duration += sessionDurationMs(s, nowMs);
        } else {
          tokens += 2500;
          if (st.startedAt && st.finishedAt) duration += Date.parse(st.finishedAt) - Date.parse(st.startedAt);
        }
      }
      const tax = switches * HARNESS_SWITCH_TOKENS;
      const small = ran.length > 0 && switches / ran.length >= 0.5;
      return {
        runId: run.id,
        title: run.title,
        pipeName: run.pipeName,
        projectId: run.projectId,
        stagesRun: ran.length,
        providerSwitches: switches,
        estimatedTokens: tokens + tax,
        durationMs: duration,
        tokenTaxWarning:
          switches >= 3 && small
            ? "Imposto de token: " + switches + " trocas de harness (~" + Math.round(tax / 100) / 10 + "k tokens só recarregando contexto). Para tarefas pequenas, use ⚡ Modo Rápido."
            : undefined,
      };
    });
    return {
      totals: {
        sessions: sessions.length,
        activeSessions: sessions.filter(isActiveSession).length,
        estimatedTokens: usage.reduce((n, u) => n + u.estimatedTokens, 0),
        durationMs: usage.reduce((n, u) => n + u.durationMs, 0),
        dailyBudgetPerHarness: DAILY_TOKEN_BUDGET,
      },
      harnesses,
      pipes,
      sessions: usage,
    };
  }
}
