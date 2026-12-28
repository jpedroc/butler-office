import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { CliHarnessConnector } from "./base.js";
import type { SessionHistory, SessionMessage } from "../shared/types.js";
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

export const HERMES_DELEGATE_TIMEOUT_MS = 240_000;

export interface HermesOptions {
  /** Binary name on PATH or absolute path to hermes(.exe). */
  cliCommand?: string;
  /** Timeout for `hermes sessions list` (ms). */
  listTimeoutMs?: number;
  /** Per-invocation provider override (--ignore-user-config --provider <provider>). */
  provider?: string;
  /** Per-invocation model override (-m <model>). */
  model?: string;
  /** Timeout (ms) for delegated sessions (default 240s). */
  sessionTimeoutMs?: number;
  /** General timeout (ms) from harnesses.hermes.timeoutMs. */
  timeoutMs?: number;
}

/** Builds argv for delegated Hermes sessions (-z one-shot + fast reasoning + optional provider/model override). */
export function hermesDelegateArgs(prompt: string, opts: { provider?: string; model?: string } = {}): string[] {
  const args = ["-z", prompt, "--reasoning", "none"];
  if (opts.provider && /^[A-Za-z0-9._-]{1,40}$/.test(opts.provider)) {
    args.push("--ignore-user-config", "--provider", opts.provider);
  }
  if (opts.model && /^[A-Za-z0-9._:/@-]{1,120}$/.test(opts.model)) {
    args.push("-m", opts.model);
  }
  return args;
}

export interface HermesSessionRow {
  id: string;
  title?: string;
  workspace?: string;
  /** As printed by Hermes ("Last Active"): YYYY-MM-DD or relative ("just now", "20m ago"). */
  lastActive?: string;
}

const HERMES_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{3,99}$/;
const LAST_ACTIVE = /^(\d{4}-\d{2}-\d{2}|just now|now|today|yesterday|\d+\s*(?:s|sec|secs|m|min|mins|h|hr|hrs|d|w|mo|y|seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago)$/i;
/** Butler's own Hermes conversations run in <dataDir>/hermes-butler; discovery hides them (they are not "existing" sessions). */
export const HERMES_BUTLER_WORKSPACE = "hermes-butler";
const blank = (v: string | undefined) => {
  const t = (v ?? "").trim();
  return !t || /^[—–-]+$/.test(t) ? undefined : t;
};

const UNIT_MS: Record<string, number> = { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3, w: 7 * 86400e3, mo: 30 * 86400e3, y: 365 * 86400e3 };
const unitKey = (u: string) => {
  const x = u.toLowerCase();
  if (x.startsWith("mo")) return "mo";
  if (x.startsWith("mi") || x === "m") return "m";
  if (x.startsWith("s")) return "s";
  if (x.startsWith("h")) return "h";
  if (x.startsWith("d")) return "d";
  if (x.startsWith("w")) return "w";
  return "y";
};

/** "2026-12-15" stays a date; "just now" / "20m ago" / "3h ago" / "yesterday" become an ISO timestamp relative to now. */
export function hermesLastActiveToIso(v: string | undefined, now = Date.now()): string | undefined {
  const t = (v ?? "").trim().toLowerCase();
  if (!t) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  if (t === "just now" || t === "now" || t === "today") return new Date(now).toISOString();
  if (t === "yesterday") return new Date(now - 86400e3).toISOString();
  const m = /^(\d+)\s*([a-z]+)\s+ago$/.exec(t);
  return m ? new Date(now - Number(m[1]) * UNIT_MS[unitKey(m[2]!)]!).toISOString() : undefined;
}

/**
 * Parses the table printed by `hermes sessions list` (v0.22.5): columns separated by 2+ spaces,
 * the ID is the last column and "Last Active" is a date (YYYY-MM-DD) or relative ("just now", "20m ago").
 * Unknown lines (header, rule, "… more not shown") are ignored.
 */
export function parseHermesSessionsList(text: string): HermesSessionRow[] {
  const out: HermesSessionRow[] = [];
  const seen = new Set<string>();
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, "").replace(/\s+$/, "");
    if (!line.trim() || /^[\s─━═\-]+$/.test(line)) continue;
    const m = /^(.*\S)\s{2,}(\S+)$/.exec(line);
    if (!m) continue;
    const id = m[2]!;
    if (!HERMES_ID.test(id) || seen.has(id)) continue;
    const parts = m[1]!.split(/\s{2,}/);
    if (parts.length < 3) continue;
    const lastActive = parts.pop()!.trim();
    if (!LAST_ACTIVE.test(lastActive)) continue;
    const workspace = blank(parts.pop());
    const title = blank(parts.join("  "));
    seen.add(id);
    out.push({ id, ...(title ? { title } : {}), ...(workspace ? { workspace } : {}), lastActive });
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
      // +20: room for Butler-owned chats that are filtered out below
      text = await runNoShell(cli, ["sessions", "list", "--limit", String(limit + 20)], { timeoutMs: opts.listTimeoutMs ?? HERMES_LIST_TIMEOUT_MS });
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") return [];
      throw new Error("hermes sessions list falhou: " + (e as Error).message);
    }
    const now = Date.now();
    return parseHermesSessionsList(text)
      .filter((r) => r.workspace !== HERMES_BUTLER_WORKSPACE)
      .slice(0, limit)
      .map((r) => existing("hermes", HERMES_RESUME, "hermes-cli", { id: r.id, title: r.title ? r.title + (r.workspace ? " · " + r.workspace : "") : r.workspace ? "(sem título) · " + r.workspace : undefined, lastActivityAt: hermesLastActiveToIso(r.lastActive, now) }));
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
    // One-shot: prints ONLY the final answer to stdout, honoring configured provider/model.
    buildArgs: (t) => hermesDelegateArgs(t.prompt, { provider: opts.provider, model: opts.model }),
    timeoutMs: opts.sessionTimeoutMs ?? (opts.timeoutMs && opts.timeoutMs >= 120_000 ? opts.timeoutMs : HERMES_DELEGATE_TIMEOUT_MS),
    discovery: hermesDiscovery(opts),
    simulate,
  });

export const HERMES_EXPORT_TIMEOUT_MS = 20_000;

/** Strict ID check: rejects flags (-...), path traversal (../), slashes, spaces. */
export function isValidHermesSessionId(id: string): boolean {
  return HERMES_ID.test(id) && !id.includes("..");
}

function epochOrIso(v: unknown): string | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    const ms = v > 1e12 ? v : v * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return epochOrIso(n);
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  return undefined;
}

function redactSecrets(text: string): string {
  return text
    .replace(/\b(sk-[A-Za-z0-9_-]{16,}|nvapi-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g, "[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, "$1[REDACTED]");
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n")
      .trim();
  }
  return "";
}

/** Parses stdout of `hermes sessions export --format jsonl --redact --session-id <id> -` into SessionHistory. */
export function parseHermesExportJsonl(jsonl: string, expectedId?: string): SessionHistory | null {
  let chosen: Record<string, unknown> | null = null;
  for (const raw of String(jsonl ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!chosen) chosen = obj;
    if (expectedId && obj.id === expectedId) {
      chosen = obj;
      break;
    }
  }
  if (!chosen) return null;
  const id = typeof chosen.id === "string" && chosen.id ? chosen.id : expectedId ?? "hermes";
  const title = typeof chosen.title === "string" && chosen.title.trim() ? chosen.title.trim() : undefined;
  const startedAt = epochOrIso(chosen.started_at);
  const lastActivityAt = epochOrIso(chosen.last_activity_at) ?? epochOrIso(chosen.ended_at) ?? startedAt;
  const rawMessages = Array.isArray(chosen.messages) ? chosen.messages : [];
  const messages: SessionMessage[] = [];
  for (const item of rawMessages) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawRole = String(rec.role ?? "").toLowerCase();
    if (rawRole !== "user" && rawRole !== "assistant") continue;
    const text = redactSecrets(extractMessageText(rec.content));
    if (!text) continue;
    const at = epochOrIso(rec.timestamp ?? rec.created_at ?? rec.at);
    messages.push({ role: rawRole, text, ...(at ? { at } : {}) });
  }
  return {
    id,
    harness: "hermes",
    origin: "existing",
    ...(title ? { title } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(lastActivityAt ? { lastActivityAt } : {}),
    messages,
    source: "hermes sessions export --redact",
    ...(messages.length === 0 ? { note: "Sessão encontrada no Hermes, mas sem mensagens de usuário/assistente registradas." } : {}),
  };
}

/** Strictly read-only: exports one Hermes session to stdout with --redact, never mutates state.db. */
export async function readHermesSessionHistory(sessionId: string, opts: HermesOptions = {}): Promise<SessionHistory> {
  if (!isValidHermesSessionId(sessionId)) {
    throw new Error("ID de sessão Hermes inválido");
  }
  const cli = opts.cliCommand || "hermes";
  if (path.isAbsolute(cli) && !existsSync(cli)) {
    return {
      id: sessionId,
      harness: "hermes",
      origin: "existing",
      messages: [],
      source: "hermes-missing",
      note: "Hermes CLI não encontrado nesta máquina para ler o histórico.",
    };
  }
  let out: string;
  try {
    out = await runNoShell(
      cli,
      ["sessions", "export", "--format", "jsonl", "--redact", "--session-id", sessionId, "-"],
      { timeoutMs: opts.listTimeoutMs ?? HERMES_EXPORT_TIMEOUT_MS, maxBytes: 8 * 1024 * 1024 },
    );
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") {
      return {
        id: sessionId,
        harness: "hermes",
        origin: "existing",
        messages: [],
        source: "hermes-missing",
        note: "Hermes CLI não instalado/encontrado no PATH.",
      };
    }
    throw new Error("hermes sessions export falhou: " + (e as Error).message);
  }
  const parsed = parseHermesExportJsonl(out, sessionId);
  if (!parsed) {
    return {
      id: sessionId,
      harness: "hermes",
      origin: "existing",
      messages: [],
      source: "hermes sessions export --redact",
      note: "Sessão não encontrada no banco local do Hermes.",
    };
  }
  return parsed;
}
