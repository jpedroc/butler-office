import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Session } from "../shared/types.js";

const exec = promisify(execFile);

/** Capabilities that do not write to the checkout. */
export const READ_ONLY_CAPABILITIES = new Set(["code_review"]);

export const isWriter = (caps: string[]) => caps.length === 0 || caps.some((c) => !READ_ONLY_CAPABILITIES.has(c));

/** First port handed to isolated worktrees (the main checkout keeps :3000). */
export const BASE_WORKTREE_PORT = 3001;

export interface Allocation {
  branch: string;
  worktree: string;
  isolated: boolean;
  /** true when a real git worktree must be / was created on disk. */
  real: boolean;
  /** Unique dev-server port for this worktree (isolated writers only). */
  assignedPort?: number;
}

export interface MaterializeResult {
  /** .env copied into the worktree with PORT (and DATABASE_URL when safe) overridden. */
  envIsolated: boolean;
  dbIsolated: boolean;
  /** Commit the worktree branched from (used for diffs/conflicts). */
  baseRef?: string;
}

/** Ports held by worktrees that were not cleaned up yet (across every project). */
export function portsInUse(sessions: Session[]): Set<number> {
  return new Set(sessions.filter((s) => s.assignedPort && !s.worktreeCleaned).map((s) => s.assignedPort!));
}

export function nextFreePort(used: Set<number>, start = BASE_WORKTREE_PORT): number {
  let p = start;
  while (used.has(p)) p++;
  return p;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

/**
 * Gives a worktree its own database when that is clearly safe:
 * - postgres/mysql on a LOCAL host → database name + "_wt_<slug>"
 * - sqlite / file: paths → file name + "_wt_<slug>" before the extension
 * Remote databases are left untouched (returns null).
 */
export function isolateDatabaseUrl(url: string, slug: string): string | null {
  const suffix = "_wt_" + slug.replace(/[^a-zA-Z0-9_]/g, "_");
  const raw = url.trim().replace(/^["']|["']$/g, "");
  if (/^(file:|sqlite:)/i.test(raw) || /\.(db|sqlite3?)(\?.*)?$/i.test(raw)) {
    const m = /^(.*?)([^/\\]+?)(\.(?:db|sqlite3?))?(\?.*)?$/i.exec(raw);
    if (!m) return null;
    return m[1]! + m[2]! + suffix + (m[3] ?? "") + (m[4] ?? "");
  }
  try {
    const u = new URL(raw);
    if (!/^(postgres|postgresql|mysql|mariadb):$/i.test(u.protocol)) return null;
    if (!LOCAL_HOSTS.has(u.hostname)) return null;
    const db = u.pathname.replace(/^\//, "");
    if (!db) return null;
    u.pathname = "/" + db + suffix;
    return u.toString();
  } catch {
    return null;
  }
}

/** Rewrites PORT and DATABASE_URL lines of a .env file (other lines untouched). */
export function isolateEnv(contents: string, port: number, slug: string): { text: string; dbIsolated: boolean } {
  const lines = contents.split(/\r?\n/);
  let hasPort = false;
  let dbIsolated = false;
  const out = lines.map((line) => {
    const m = /^(\s*(?:export\s+)?)([A-Z0-9_]+)(\s*=\s*)(.*)$/.exec(line);
    if (!m) return line;
    if (m[2] === "PORT") {
      hasPort = true;
      return m[1] + "PORT" + m[3] + port;
    }
    if (m[2] === "DATABASE_URL") {
      const next = isolateDatabaseUrl(m[4]!, slug);
      if (next) {
        dbIsolated = true;
        const quoted = /^["']/.test(m[4]!.trim());
        return m[1] + "DATABASE_URL" + m[3] + (quoted ? '"' + next + '"' : next);
      }
    }
    return line;
  });
  if (!hasPort) {
    while (out.length && out[out.length - 1] === "") out.pop();
    out.push("PORT=" + port, "");
  }
  return { text: "# butler-office: worktree isolado (porta e banco próprios)\n" + out.join("\n"), dbIsolated };
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", ["-C", cwd, ...args]);
  return stdout;
}

async function gitOk(cwd: string, args: string[]): Promise<boolean> {
  try {
    await exec("git", ["-C", cwd, ...args]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Multi-agent worktree coordinator.
 * - Readers (review) share the main checkout.
 * - The first writer may use the main checkout.
 * - 2+ concurrent writers in the same project (even of the SAME harness) each
 *   get their own branch + git worktree + dev-server port (3001, 3002, …).
 * - Real worktrees get a copy of the repo's gitignored .env with PORT and a
 *   local DATABASE_URL isolated, so parallel servers/tests never collide.
 * When the project has no local git repo configured, worktrees are simulated
 * (names only) so the flow is still visible.
 */
export class WorktreeCoordinator {
  constructor(private readonly opts: { isolationEnabled: () => Promise<boolean> }) {}

  isolationEnabled(): Promise<boolean> {
    return this.opts.isolationEnabled();
  }

  plan(input: {
    projectId: string;
    repoPath?: string;
    harness: string;
    taskId: string;
    capabilities: string[];
    active: Session[];
    isolation: boolean;
    /** Ports already taken by other worktrees (all projects). */
    usedPorts?: Set<number>;
  }): Allocation {
    const writer = isWriter(input.capabilities);
    const activeWriters = input.active.filter((s) => (s.status === "running" || s.status === "waiting") && isWriter(s.capabilities));
    const mustIsolate = writer && activeWriters.length >= 1 && input.isolation;
    const base = input.repoPath ?? "(" + input.projectId + ")";
    if (!mustIsolate) return { branch: writer ? "main" : "main (leitura)", worktree: base, isolated: false, real: false };
    const branch = "butler/" + input.harness + "/" + input.taskId;
    const rel = path.join(".worktrees", input.harness + "-" + input.taskId);
    const used = new Set([...(input.usedPorts ?? []), ...portsInUse(input.active)]);
    const assignedPort = nextFreePort(used);
    if (input.repoPath && existsSync(path.join(input.repoPath, ".git"))) {
      return { branch, worktree: path.join(input.repoPath, rel), isolated: true, real: true, assignedPort };
    }
    return { branch, worktree: base + "/" + rel.split(path.sep).join("/"), isolated: true, real: false, assignedPort };
  }

  async materialize(alloc: Allocation, repoPath?: string, slug?: string): Promise<MaterializeResult> {
    const res: MaterializeResult = { envIsolated: false, dbIsolated: false };
    if (!alloc.real || !repoPath) return res;
    res.baseRef = (await git(repoPath, ["rev-parse", "HEAD"]).catch(() => "")).trim() || undefined;
    if (!existsSync(alloc.worktree)) {
      await mkdir(path.dirname(alloc.worktree), { recursive: true });
      await git(repoPath, ["worktree", "add", "-b", alloc.branch, alloc.worktree]);
    }
    await this.excludeWorktreesDir(repoPath);
    const env = path.join(repoPath, ".env");
    // only a .env that git ignores is copied: secrets never end up in a commit
    if (alloc.assignedPort && existsSync(env) && (await gitOk(repoPath, ["check-ignore", "-q", ".env"]))) {
      const target = path.join(alloc.worktree, ".env");
      const { text, dbIsolated } = isolateEnv(await readFile(env, "utf8"), alloc.assignedPort, slug ?? path.basename(alloc.worktree));
      await copyFile(env, target); // keeps file mode
      await writeFile(target, text);
      if (!(await gitOk(alloc.worktree, ["check-ignore", "-q", ".env"]))) {
        const common = (await git(alloc.worktree, ["rev-parse", "--git-common-dir"])).trim();
        await appendFile(path.resolve(alloc.worktree, common, "info", "exclude"), "\n.env\n");
      }
      res.envIsolated = true;
      res.dbIsolated = dbIsolated;
    }
    return res;
  }

  /** Keeps .worktrees/ out of "git status" of the main checkout. */
  private async excludeWorktreesDir(repoPath: string) {
    try {
      const common = (await git(repoPath, ["rev-parse", "--git-common-dir"])).trim();
      const file = path.resolve(repoPath, common, "info", "exclude");
      const cur = existsSync(file) ? await readFile(file, "utf8") : "";
      if (!cur.split(/\r?\n/).includes(".worktrees/")) {
        await mkdir(path.dirname(file), { recursive: true });
        await appendFile(file, (cur.endsWith("\n") || !cur ? "" : "\n") + ".worktrees/\n");
      }
    } catch {
      /* best effort */
    }
  }

  /** Removes a real worktree directory (the branch and its commits are kept). */
  async remove(repoPath: string, worktree: string): Promise<boolean> {
    if (!existsSync(worktree)) return false;
    await git(repoPath, ["worktree", "remove", "--force", worktree]);
    await git(repoPath, ["worktree", "prune"]).catch(() => "");
    return true;
  }

  /** Backwards-compatible one-shot helper. */
  async allocate(input: { projectId: string; repoPath?: string; harness: string; taskId: string; capabilities: string[]; active: Session[] }): Promise<Allocation> {
    const alloc = this.plan({ ...input, isolation: await this.isolationEnabled() });
    await this.materialize(alloc, input.repoPath, input.taskId);
    return alloc;
  }
}

/* ------------------------- files touched by a session ------------------------- */

/** Files changed in a real checkout/worktree since baseRef (committed + uncommitted + untracked). */
export async function gitChangedFiles(cwd: string, baseRef?: string): Promise<string[]> {
  const files = new Set<string>();
  const add = (out: string) => out.split("\n").map((l) => l.trim()).filter(Boolean).forEach((f) => files.add(f));
  add(await git(cwd, ["diff", "--name-only", baseRef ?? "HEAD"]).catch(() => ""));
  add(await git(cwd, ["ls-files", "--others", "--exclude-standard"]).catch(() => ""));
  files.delete(".env");
  return [...files].filter((f) => !f.startsWith(".worktrees/")).sort();
}

/** Unified diff of a real checkout/worktree since baseRef (untracked files shown as new). */
export async function gitUnifiedDiff(cwd: string, baseRef?: string): Promise<string> {
  let out = await git(cwd, ["diff", "--no-color", baseRef ?? "HEAD"]).catch(() => "");
  const untracked = (await git(cwd, ["ls-files", "--others", "--exclude-standard"]).catch(() => ""))
    .split("\n")
    .map((l) => l.trim())
    .filter((f) => f && f !== ".env" && !f.startsWith(".worktrees/"));
  for (const f of untracked) {
    try {
      await exec("git", ["-C", cwd, "diff", "--no-color", "--no-index", "/dev/null", f]);
    } catch (e) {
      // --no-index exits 1 when files differ; the diff is on stdout
      out += (e as { stdout?: string }).stdout ?? "";
    }
  }
  return out;
}
