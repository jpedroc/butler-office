import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { CliHarnessConnector } from "./base.js";
import { existing, type ConnectorDiscovery, type SessionProvider } from "./discovery.js";

/**
 * Hermes Agent (Nous Research) — first-class connector, validated against v0.22.5.
 *
 * - Execution: one-shot mode `hermes -z "<prompt>"` prints ONLY the final answer to stdout.
 * - Discovery: the official CLI listing `hermes sessions list --limit N` (no shell,
 *   short timeout, metadata only: title, workspace, last active date, id).
 * - Resume: `hermes --resume <id>`.
 *
 * The binary is `hermes` on PATH or harnesses.hermes.cliCommand
 * (e.g. C:/Users/<você>/AppData/Local/hermes/bin/hermes.exe on Windows).
 */

export const HERMES_RESUME = "hermes --resume {id}";
export const HERMES_LIST_LIMIT = 40;
export const HERMES_LIST_TIMEOUT_MS = 15_000;

export interface HermesOptions {
  /** Binary name on PATH or absolute path to hermes(.exe). */
  cliCommand?: string;
  /** Timeout for `hermes sessions list` (ms). */
  listTimeoutMs?: number;
}

export interface HermesSessionRow {
  id: string;
  title?: string;
  workspace?: string;
  /** YYYY-MM-DD as printed by Hermes ("Last Active"). */
  lastActive?: string;
}

const ROW = /^(.*?)\s{2,}(\S.*?)\s{2,}(\d{4}-\d{2}-\d{2})\s+(\S+)\s*$/;
const HERMES_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{3,99}$/;
const blank = (v: string | undefined) => {
  const t = (v ?? "").trim();
  return !t || /^[—–-]+$/.test(t) ? undefined : t;
};

/** Parses the table printed by `hermes sessions list` (v0.22.5). Unknown lines are ignored. */
export function parseHermesSessionsList(text: string): HermesSessionRow[] {
  const out: HermesSessionRow[] = [];
  const seen = new Set<string>();
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, "").replace(/\s+$/, "");
    if (!line.trim() || /^[\s─━═\-]+$/.test(line)) continue;
    const m = ROW.exec(line);
    if (!m) continue;
    const [, title, workspace, lastActive, id] = m as unknown as [string, string, string, string, string];
    if (!HERMES_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, ...(blank(title) ? { title: blank(title) } : {}), ...(blank(workspace) ? { workspace: blank(workspace) } : {}), lastActive });
  }
  return out;
}

/** Runs a binary WITHOUT a shell; resolves stdout or rejects with a short reason. ENOENT -> code "ENOENT". */
export function runNoShell(cmd: string, args: string[], opts: { timeoutMs: number; cwd?: string; maxBytes?: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      { shell: false, windowsHide: true, timeout: opts.timeoutMs, maxBuffer: opts.maxBytes ?? 4 * 1024 * 1024, encoding: "utf8", ...(opts.cwd ? { cwd: opts.cwd } : {}), env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", NO_COLOR: "1" } },
      (err, stdout, stderr) => {
        if (err) {
          const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
          const reason = e.code === "ENOENT" ? "ENOENT" : e.killed || e.signal === "SIGTERM" ? "timeout após " + opts.timeoutMs + " ms" : (String(stderr || "").trim().split(/\r?\n/).slice(-2).join(" ") || e.message).slice(0, 240);
          const out = new Error(reason) as Error & { code?: string };
          out.code = e.code === "ENOENT" ? "ENOENT" : undefined;
          reject(out);
          return;
        }
        resolve(String(stdout ?? ""));
      },
    );
    // Never leave stdin open: CLIs may wait for piped input when stdin is not a TTY.
    child.stdin?.end();
  });
}

/** Read-only discovery via `hermes sessions list`. Hermes missing -> [] (never invented sessions). */
export function hermesSessionsProvider(opts: HermesOptions = {}): SessionProvider {
  const cli = opts.cliCommand || "hermes";
  return async (d) => {
    if (path.isAbsolute(cli) && !existsSync(cli)) return [];
    const limit = Math.max(1, Math.min(200, Math.floor(d.limit ?? HERMES_LIST_LIMIT)));
    let text: string;
    try {
      text = await runNoShell(cli, ["sessions", "list", "--limit", String(limit)], { timeoutMs: opts.listTimeoutMs ?? HERMES_LIST_TIMEOUT_MS });
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") return [];
      throw new Error("hermes sessions list falhou: " + (e as Error).message);
    }
    return parseHermesSessionsList(text)
      .slice(0, limit)
      .map((r) => existing("hermes", HERMES_RESUME, "hermes-cli", { id: r.id, title: r.title ? r.title + (r.workspace ? " · " + r.workspace : "") : r.workspace ? "(sem título) · " + r.workspace : undefined, lastActivityAt: r.lastActive }));
  };
}

export function hermesDiscovery(opts: HermesOptions = {}): ConnectorDiscovery {
  return {
    support: {
      status: "supported",
      method: "hermes sessions list",
      resumeCommandTemplate: HERMES_RESUME,
      notes: "Lista sessões oficiais via CLI (hermes sessions list --limit 40)",
    },
    provider: hermesSessionsProvider(opts),
  };
}

export const createHermesConnector = (simulate?: boolean, opts: HermesOptions = {}) =>
  new CliHarnessConnector({
    id: "hermes",
    name: "Hermes",
    cliCommand: opts.cliCommand || "hermes",
    capabilities: ["code_edit", "docs", "research"],
    avatar: { body: "#c026d3", hair: "#3b0764", accent: "#f5d0fe", glyph: "🟣", badge: "HM" },
    // One-shot: prints ONLY the final answer to stdout.
    buildArgs: (t) => ["-z", t.prompt],
    discovery: hermesDiscovery(opts),
    simulate,
  });
