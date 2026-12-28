import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ConnectorRegistry, DiscoveryOptions, SessionProvider } from "../connectors/index.js";
import type {
  ButlerMode,
  DiscoveredSession,
  HarnessDiscoveryReport,
  MatchedSession,
  Session,
  UnlinkedSession,
  Workfront,
  WorkfrontBoard,
  WorkfrontRepo,
} from "../shared/types.js";
import type { OfficeBus } from "./bus.js";
import { withFileLock } from "./lock.js";
import { ConflictError, NotFoundError, ValidationError, slugify } from "./store.js";

/* ------------------------------------------------------------------------- */
/* Repo resolution (read-only)                                               */
/* ------------------------------------------------------------------------- */

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/**
 * Walks up from cwd to the checkout root. A linked worktree (".git" FILE with
 * "gitdir: <main>/.git/worktrees/<name>") resolves to its MAIN repository, so
 * sessions in different worktrees of one repo land in the same Frente.
 */
export function resolveRepo(cwd: string | undefined): { repoRoot: string; worktree: boolean } | null {
  if (!cwd) return null;
  let dir = real(cwd);
  for (let i = 0; i < 40; i++) {
    const git = path.join(dir, ".git");
    if (existsSync(git)) {
      try {
        if (statSync(git).isFile()) {
          const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(git, "utf8"));
          const gitdir = m?.[1]?.trim();
          if (gitdir) {
            const abs = path.resolve(dir, gitdir);
            const wt = /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(abs);
            if (wt?.[1]) return { repoRoot: real(wt[1]), worktree: true };
          }
        }
      } catch {
        /* unreadable .git — treat the folder as the root */
      }
      return { repoRoot: dir, worktree: false };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // Not a git checkout: keep the observed folder itself (still matchable by path).
  return { repoRoot: real(cwd), worktree: false };
}

/* ------------------------------------------------------------------------- */
/* Workfronts store (<dataDir>/workfronts.json)                              */
/* ------------------------------------------------------------------------- */

export class WorkfrontStore {
  readonly file: string;
  constructor(dataDir: string) {
    this.file = path.join(dataDir, "workfronts.json");
  }

  async list(): Promise<Workfront[]> {
    if (!existsSync(this.file)) return [];
    const raw = JSON.parse(await readFile(this.file, "utf8")) as { workfronts?: Workfront[] };
    return Array.isArray(raw.workfronts) ? raw.workfronts : [];
  }

  async get(id: string): Promise<Workfront> {
    const w = (await this.list()).find((x) => x.id === id);
    if (!w) throw new NotFoundError("Frente não encontrada: " + id);
    return w;
  }

  private async mutate<T>(fn: (all: Workfront[]) => T | Promise<T>): Promise<T> {
    return withFileLock(this.file, async () => {
      const all = await this.list();
      const out = await fn(all);
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = this.file + "." + process.pid + "." + Date.now() + ".tmp";
      await writeFile(tmp, JSON.stringify({ workfronts: all }, null, 2) + "\n");
      await rename(tmp, this.file);
      return out;
    });
  }

  async create(input: { name?: string; description?: string; repos?: Array<string | Partial<WorkfrontRepo>>; sessionKeys?: string[] }): Promise<Workfront> {
    const name = input.name?.trim();
    if (!name) throw new ValidationError("name é obrigatório");
    const now = new Date().toISOString();
    const w: Workfront = { id: slugify(name), name, description: input.description?.trim() ?? "", repos: normalizeRepos(input.repos ?? []), sessionKeys: normalizeKeys(input.sessionKeys ?? []), createdAt: now, updatedAt: now };
    return this.mutate((all) => {
      if (all.some((x) => x.id === w.id)) throw new ConflictError("Já existe: " + w.id);
      all.push(w);
      return w;
    });
  }

  async update(id: string, patch: { name?: string; description?: string; repos?: Array<string | Partial<WorkfrontRepo>>; sessionKeys?: string[] }): Promise<Workfront> {
    return this.mutate((all) => {
      const w = all.find((x) => x.id === id);
      if (!w) throw new NotFoundError("Frente não encontrada: " + id);
      if (patch.name !== undefined) {
        if (!patch.name.trim()) throw new ValidationError("name não pode ser vazio");
        w.name = patch.name.trim();
      }
      if (patch.description !== undefined) w.description = String(patch.description);
      if (patch.repos !== undefined) w.repos = normalizeRepos(patch.repos);
      if (patch.sessionKeys !== undefined) w.sessionKeys = normalizeKeys(patch.sessionKeys);
      w.updatedAt = new Date().toISOString();
      return w;
    });
  }

  async remove(id: string): Promise<void> {
    await this.mutate((all) => {
      const i = all.findIndex((x) => x.id === id);
      if (i < 0) throw new NotFoundError("Frente não encontrada: " + id);
      all.splice(i, 1);
    });
  }

  async linkRepo(id: string, repo: string | Partial<WorkfrontRepo>): Promise<Workfront> {
    const [r] = normalizeRepos([repo]);
    if (!r) throw new ValidationError("path é obrigatório");
    const w = await this.get(id);
    if (w.repos.some((x) => x.path === r.path)) return w;
    return this.update(id, { repos: [...w.repos, r] });
  }

  async unlinkRepo(id: string, repoPath: string): Promise<Workfront> {
    const w = await this.get(id);
    return this.update(id, { repos: w.repos.filter((x) => x.path !== repoPath && x.path !== path.resolve(repoPath)) });
  }

  /** Explicit link: removes the key from every other Frente so a session never belongs to two. */
  async linkSession(id: string, key: string): Promise<Workfront> {
    const [k] = normalizeKeys([key]);
    if (!k) throw new ValidationError("key deve ser <harness>:<id>");
    await this.get(id);
    return this.mutate((all) => {
      for (const w of all) w.sessionKeys = w.sessionKeys.filter((x) => x !== k);
      const w = all.find((x) => x.id === id)!;
      w.sessionKeys.push(k);
      w.updatedAt = new Date().toISOString();
      return w;
    });
  }

  async unlinkSession(id: string, key: string): Promise<Workfront> {
    const w = await this.get(id);
    return this.update(id, { sessionKeys: w.sessionKeys.filter((x) => x !== key) });
  }
}

function normalizeRepos(list: Array<string | Partial<WorkfrontRepo>>): WorkfrontRepo[] {
  const out: WorkfrontRepo[] = [];
  for (const item of list) {
    const p = typeof item === "string" ? item : item?.path;
    if (typeof p !== "string" || !p.trim()) throw new ValidationError("cada repo precisa de path");
    if (!path.isAbsolute(p.trim())) throw new ValidationError("path do repo deve ser absoluto: " + p);
    const abs = path.resolve(p.trim());
    const label = (typeof item === "object" && item.label?.trim()) || path.basename(abs);
    if (!out.some((x) => x.path === abs)) out.push({ path: abs, label });
  }
  return out;
}

const KEY = /^[a-z0-9][a-z0-9_-]{0,40}:[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
function normalizeKeys(keys: string[]): string[] {
  if (!Array.isArray(keys)) throw new ValidationError("sessionKeys deve ser lista");
  for (const k of keys) if (typeof k !== "string" || !KEY.test(k)) throw new ValidationError("session key inválida: " + String(k));
  return [...new Set(keys)];
}

/* ------------------------------------------------------------------------- */
/* Discovery service: existing (harness) + butler sessions                   */
/* ------------------------------------------------------------------------- */

export type DiscoveryConfig = Record<string, { dir?: string; exportFile?: string; limit?: number }>;

export class SessionDiscovery {
  constructor(
    private readonly registry: ConnectorRegistry,
    private readonly bus: OfficeBus,
    private readonly opts: { mode: ButlerMode; config?: DiscoveryConfig; providers?: Record<string, SessionProvider> } ,
  ) {}

  private optionsFor(id: string): DiscoveryOptions {
    return { ...(this.opts.config?.[id] ?? {}) };
  }

  /** Per-harness truth table + raw sessions (errors are reported, never hidden). */
  async scan(): Promise<{ reports: HarnessDiscoveryReport[]; sessions: DiscoveredSession[] }> {
    const reports: HarnessDiscoveryReport[] = [];
    const sessions: DiscoveredSession[] = [];
    for (const info of this.registry.list()) {
      const c = this.registry.get(info.id);
      if (!c) continue;
      const support = c.discoverySupport ?? { status: "blocked" as const, method: "nenhum", notes: "Conector não declara descoberta de sessões." };
      const o = this.optionsFor(c.id);
      const override = this.opts.providers?.[c.id];
      const report: HarnessDiscoveryReport = { harness: c.id, name: c.name, support, sessionsFound: 0, ...(o.exportFile ? { source: path.basename(o.exportFile) } : o.dir ? { source: path.basename(o.dir) } : {}) };
      try {
        const found = override ? await override(o) : c.discoverSessions ? await c.discoverSessions(o) : [];
        const clean = found.filter((x) => x.origin === "existing" && x.harness === c.id);
        report.sessionsFound = clean.length;
        sessions.push(...clean);
      } catch (e) {
        report.error = (e as Error).message;
      }
      reports.push(report);
    }
    return { reports, sessions };
  }

  /** Sessions Butler itself created (origin "butler"). In real mode demo projects never exist. */
  async butlerSessions(): Promise<DiscoveredSession[]> {
    const out: DiscoveredSession[] = [];
    for (const p of await this.bus.projects.list()) {
      for (const s of p.sessions) out.push(fromButler(s, p.repoPath));
    }
    return out;
  }

  async all(): Promise<{ sessions: DiscoveredSession[]; reports: HarnessDiscoveryReport[] }> {
    const { reports, sessions } = await this.scan();
    const all = [...sessions, ...(await this.butlerSessions())].map(withRepo);
    all.sort((a, b) => (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""));
    return { sessions: all, reports };
  }
}

function fromButler(s: Session, repoPath?: string): DiscoveredSession {
  const cwd = s.worktree && path.isAbsolute(s.worktree) && existsSync(s.worktree) ? s.worktree : repoPath;
  const last = s.finishedAt ?? s.startedAt;
  const state = s.status === "running" ? "running" : s.status === "waiting" ? "waiting" : "finished";
  const label =
    state === "running" ? "Em execução pelo Butler desde " + s.startedAt
    : state === "waiting" ? "Aguardando aprovação no Butler desde " + s.startedAt
    : "Encerrada no Butler em " + last;
  return {
    key: "butler:" + s.id,
    id: s.id,
    harness: s.harness,
    origin: "butler",
    title: s.focus + " · " + s.task.split("\n")[0]!.slice(0, 80),
    ...(cwd ? { cwd } : {}),
    branch: s.branch,
    startedAt: s.startedAt,
    lastActivityAt: last,
    activityState: state,
    activityLabel: label,
    source: "butler",
    projectId: s.projectId,
  };
}

function withRepo(s: DiscoveredSession): DiscoveredSession {
  const r = resolveRepo(s.cwd);
  return r ? { ...s, repoRoot: r.repoRoot, repoName: path.basename(r.repoRoot), worktree: r.worktree } : s;
}

/* ------------------------------------------------------------------------- */
/* Board: Frentes + "Sem vínculo" (never force an ambiguous match)           */
/* ------------------------------------------------------------------------- */

export function buildBoard(mode: ButlerMode, workfronts: Workfront[], sessions: DiscoveredSession[]): WorkfrontBoard {
  const fronts = workfronts.map((w) => ({ workfront: w, sessions: [] as MatchedSession[] }));
  const unlinked: UnlinkedSession[] = [];
  const repoRoots = workfronts.map((w) => w.repos.map((r) => real(r.path)));
  for (const s of sessions) {
    const explicit = workfronts.map((w, i) => (w.sessionKeys.includes(s.key) ? i : -1)).filter((i) => i >= 0);
    if (explicit.length === 1) {
      fronts[explicit[0]!]!.sessions.push({ ...s, matchReason: "vínculo explícito" });
      continue;
    }
    if (explicit.length > 1) {
      unlinked.push({ ...s, reason: "vinculada a mais de uma frente", candidates: explicit.map((i) => workfronts[i]!.name) });
      continue;
    }
    if (!s.repoRoot) {
      unlinked.push({ ...s, reason: "sem diretório observado", candidates: [] });
      continue;
    }
    const byRepo = repoRoots.map((roots, i) => (roots.includes(s.repoRoot!) ? i : -1)).filter((i) => i >= 0);
    if (byRepo.length === 1) {
      fronts[byRepo[0]!]!.sessions.push({ ...s, matchReason: "repo " + (s.repoName ?? s.repoRoot) + (s.worktree ? " (worktree)" : "") });
    } else if (byRepo.length > 1) {
      unlinked.push({ ...s, reason: "repo está em mais de uma frente (ambíguo)", candidates: byRepo.map((i) => workfronts[i]!.name) });
    } else {
      unlinked.push({ ...s, reason: "repo " + (s.repoName ?? "?") + " não pertence a nenhuma frente", candidates: [] });
    }
  }
  return { mode, fronts, unlinked, generatedAt: new Date().toISOString() };
}
