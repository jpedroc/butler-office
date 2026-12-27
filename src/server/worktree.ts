import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Session } from "../shared/types.js";

const exec = promisify(execFile);

/** Capabilities that do not write to the checkout. */
export const READ_ONLY_CAPABILITIES = new Set(["code_review"]);

export const isWriter = (caps: string[]) => caps.length === 0 || caps.some((c) => !READ_ONLY_CAPABILITIES.has(c));

export interface Allocation {
  branch: string;
  worktree: string;
  isolated: boolean;
  /** true when a real git worktree was created on disk. */
  real: boolean;
}

/**
 * Multi-agent worktree coordinator.
 * - Readers (review) share the main checkout.
 * - The first writer may use the main checkout.
 * - 2+ concurrent writers in the same project each get their own branch + git worktree.
 * When the project has no local git repo configured, worktrees are simulated
 * (names only) so the flow is still visible.
 */
export class WorktreeCoordinator {
  constructor(private readonly opts: { isolationEnabled: () => Promise<boolean> }) {}

  async allocate(input: { projectId: string; repoPath?: string; harness: string; taskId: string; capabilities: string[]; active: Session[] }): Promise<Allocation> {
    const writer = isWriter(input.capabilities);
    const activeWriters = input.active.filter((s) => (s.status === "running" || s.status === "waiting") && isWriter(s.capabilities));
    const mustIsolate = writer && activeWriters.length >= 1 && (await this.opts.isolationEnabled());
    const base = input.repoPath ?? "(" + input.projectId + ")";
    if (!mustIsolate) {
      return { branch: writer ? "main" : "main (leitura)", worktree: base, isolated: false, real: false };
    }
    const branch = "butler/" + input.harness + "/" + input.taskId;
    const rel = path.join(".worktrees", input.harness + "-" + input.taskId);
    if (input.repoPath && existsSync(path.join(input.repoPath, ".git"))) {
      const wt = path.join(input.repoPath, rel);
      await exec("git", ["-C", input.repoPath, "worktree", "add", "-b", branch, wt]);
      return { branch, worktree: wt, isolated: true, real: true };
    }
    return { branch, worktree: base + "/" + rel.split(path.sep).join("/"), isolated: true, real: false };
  }
}
