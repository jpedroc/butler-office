import { existsSync, readdirSync, statSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { DiscoveredSession, DiscoverySupport } from "../shared/types.js";

export type { DiscoveredSession, DiscoverySupport } from "../shared/types.js";

/**
 * Read-only discovery of sessions a harness ran OUTSIDE Butler Office.
 *
 * Rules: metadata only (id, cwd, branch, timestamps) — message content is never
 * read; no CLI is invoked, no login is used, nothing is written; a missing or
 * unreadable directory yields an empty list (never demo or fabricated sessions).
 * The on-disk formats are not a stable public API, so readers are best-effort
 * and the directory is configurable.
 */
export interface DiscoveryOptions {
  /** Sessions directory override (tests, custom installs). */
  dir?: string;
  /** User-maintained JSON export: [{ id, cwd?, branch?, lastActivityAt?, title? }]. */
  exportFile?: string;
  /** Newest N session files to read (default 40). */
  limit?: number;
}

export type SessionProvider = (opts: DiscoveryOptions) => Promise<DiscoveredSession[]>;

export interface ConnectorDiscovery {
  support: DiscoverySupport;
  provider?: SessionProvider;
}

export const BLOCKED_DISCOVERY: ConnectorDiscovery = {
  support: { status: "blocked", method: "nenhum", notes: "Este conector não declara um leitor de sessões existentes." },
};

export const observedLabel = (iso?: string) => "Última atividade observada: " + (iso ?? "desconhecida");
export const fillResume = (tpl: string | undefined, id: string) => (tpl ? tpl.replace(/\{id\}/g, id) : undefined);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{3,99}$/;

export function existing(harness: string, tpl: string | undefined, source: string, m: { id: string; cwd?: string; branch?: string; startedAt?: string; lastActivityAt?: string; title?: string }): DiscoveredSession {
  return {
    key: harness + ":" + m.id,
    id: m.id,
    harness,
    origin: "existing",
    ...(m.title ? { title: m.title } : {}),
    ...(m.cwd ? { cwd: m.cwd } : {}),
    ...(m.branch ? { branch: m.branch } : {}),
    ...(m.startedAt ? { startedAt: m.startedAt } : {}),
    ...(m.lastActivityAt ? { lastActivityAt: m.lastActivityAt } : {}),
    activityState: "observed",
    activityLabel: observedLabel(m.lastActivityAt),
    ...(tpl ? { resumeCommand: fillResume(tpl, m.id) } : {}),
    source,
  };
}

async function readChunk(file: string, fromEnd: boolean, bytes: number): Promise<string> {
  const fh = await open(file, "r");
  try {
    const size = (await fh.stat()).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, fromEnd ? size - len : 0);
    return buf.toString("utf8");
  } finally {
    await fh.close();
  }
}

type Json = Record<string, unknown>;
function jsonLines(text: string, dropFirstPartial = false): Json[] {
  const lines = text.split(/\r?\n/);
  if (dropFirstPartial) lines.shift();
  const out: Json[] = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try {
      const v = JSON.parse(l) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) out.push(v as Json);
    } catch {
      /* partial / corrupt line — skip */
    }
  }
  return out;
}

const s = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
const iso = (v: unknown) => {
  const t = s(v);
  return t && !Number.isNaN(Date.parse(t)) ? new Date(t).toISOString() : undefined;
};

function newestFiles(roots: string[], match: (name: string) => boolean, depth: number, limit: number): Array<{ file: string; mtimeMs: number }> {
  const out: Array<{ file: string; mtimeMs: number }> = [];
  const walk = (dir: string, d: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const abs = path.join(dir, n);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (d < depth) walk(abs, d + 1);
      } else if (st.isFile() && match(n)) out.push({ file: abs, mtimeMs: st.mtimeMs });
    }
  };
  for (const r of roots) walk(r, 0);
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
}

/* ----------------------------- Claude Code ----------------------------- */

export const CLAUDE_RESUME = "claude --resume {id}";
export const defaultClaudeDir = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude"), "projects");

/** ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl — reads sessionId, cwd, gitBranch, timestamps and summary lines only. */
export const claudeSessionsProvider: SessionProvider = async (opts) => {
  const dir = opts.dir ?? defaultClaudeDir();
  if (!existsSync(dir)) return [];
  const files = newestFiles([dir], (n) => n.endsWith(".jsonl"), 1, opts.limit ?? 40);
  const out: DiscoveredSession[] = [];
  for (const f of files) {
    try {
      const head = jsonLines(await readChunk(f.file, false, 256 * 1024));
      const tail = jsonLines(await readChunk(f.file, true, 64 * 1024), true);
      const all = [...head, ...tail];
      const id = s(all.find((o) => s(o.sessionId))?.sessionId) ?? path.basename(f.file, ".jsonl");
      if (!SAFE_ID.test(id)) continue;
      const stamps = all.map((o) => iso(o.timestamp)).filter((x): x is string => !!x);
      out.push(
        existing("claude", CLAUDE_RESUME, "claude-jsonl", {
          id,
          cwd: s(all.find((o) => s(o.cwd))?.cwd),
          branch: s(all.find((o) => s(o.gitBranch))?.gitBranch),
          title: s(all.find((o) => o.type === "summary" && s(o.summary))?.summary),
          startedAt: stamps[0],
          lastActivityAt: stamps.length ? stamps.reduce((a, b) => (a > b ? a : b)) : new Date(f.mtimeMs).toISOString(),
        }),
      );
    } catch {
      /* unreadable file — skip, never invent */
    }
  }
  return out;
};

/* -------------------------------- Codex -------------------------------- */

export const CODEX_RESUME = "codex resume {id}";
export const defaultCodexDir = () => path.join(process.env.CODEX_HOME || path.join(homedir(), ".codex"), "sessions");

/** ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl — reads the session_meta line (id, cwd, git.branch, timestamp) and the last timestamp. */
export const codexSessionsProvider: SessionProvider = async (opts) => {
  const dir = opts.dir ?? defaultCodexDir();
  if (!existsSync(dir)) return [];
  const files = newestFiles([dir], (n) => /^rollout-.*\.jsonl$/.test(n), 4, opts.limit ?? 40);
  const out: DiscoveredSession[] = [];
  for (const f of files) {
    try {
      const head = jsonLines(await readChunk(f.file, false, 64 * 1024));
      const first = head[0];
      if (!first) continue;
      const meta = (first.type === "session_meta" && first.payload && typeof first.payload === "object" ? first.payload : first) as Json;
      const git = (meta.git && typeof meta.git === "object" ? meta.git : {}) as Json;
      const fromName = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(f.file)?.[1];
      const id = s(meta.id) ?? fromName;
      if (!id || !SAFE_ID.test(id)) continue;
      const tail = jsonLines(await readChunk(f.file, true, 64 * 1024), true);
      const stamps = [...head, ...tail].map((o) => iso(o.timestamp)).filter((x): x is string => !!x);
      out.push(
        existing("codex", CODEX_RESUME, "codex-rollout", {
          id,
          cwd: s(meta.cwd),
          branch: s(git.branch),
          startedAt: iso(meta.timestamp) ?? stamps[0],
          lastActivityAt: stamps.length ? stamps.reduce((a, b) => (a > b ? a : b)) : new Date(f.mtimeMs).toISOString(),
        }),
      );
    } catch {
      /* skip */
    }
  }
  return out;
};

/* ------------------------- user export (any harness) ------------------------- */

/** Reads a JSON array the USER exported/maintains — used where the CLI has no documented listing. */
export function exportFileProvider(harness: string, resumeTemplate?: string): SessionProvider {
  return async (opts) => {
    if (!opts.exportFile || !existsSync(opts.exportFile)) return [];
    const raw = JSON.parse(await readFile(opts.exportFile, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((x): x is Json => !!x && typeof x === "object")
      .map((x) => ({ id: s(x.id), cwd: s(x.cwd), branch: s(x.branch), title: s(x.title), lastActivityAt: iso(x.lastActivityAt) }))
      .filter((x): x is typeof x & { id: string } => !!x.id && SAFE_ID.test(x.id))
      .slice(0, opts.limit ?? 200)
      .map((x) => existing(harness, resumeTemplate, "export-file", x));
  };
}

/* --------------------------- per-harness reports --------------------------- */

export const CLAUDE_DISCOVERY: ConnectorDiscovery = {
  support: {
    status: "supported",
    method: "Metadados dos JSONL locais do Claude Code (~/.claude/projects, CLAUDE_CONFIG_DIR ou discovery.claude.dir)",
    resumeCommandTemplate: CLAUDE_RESUME,
    notes: "Só sessionId, cwd, gitBranch e timestamps — nunca o conteúdo. Sem CLI e sem login. Formato interno não é API estável: leitura best-effort.",
  },
  provider: claudeSessionsProvider,
};

export const CODEX_DISCOVERY: ConnectorDiscovery = {
  support: {
    status: "supported",
    method: "Linha session_meta dos rollout-*.jsonl do Codex (~/.codex/sessions, CODEX_HOME ou discovery.codex.dir)",
    resumeCommandTemplate: CODEX_RESUME,
    notes: "Só id, cwd, branch e timestamps — nunca o conteúdo. Sem CLI e sem login. Formato interno não é API estável: leitura best-effort.",
  },
  provider: codexSessionsProvider,
};

export const NITRO_DISCOVERY: ConnectorDiscovery = {
  support: {
    status: "resume_only",
    method: "Retomada por ID (nitro --resume <id>); listagem não confirmada",
    resumeCommandTemplate: "nitro --resume {id}",
    notes: "O CLI do Nitro não expõe listagem documentada, então nada é lido do disco. Opcional: discovery.nitro.exportFile com um JSON exportado por você.",
  },
};

export const CURSOR_DISCOVERY: ConnectorDiscovery = {
  support: {
    status: "resume_only",
    method: "Retomada por ID (cursor-agent --resume <chatId>); sem listagem headless",
    resumeCommandTemplate: "cursor-agent --resume {id}",
    notes: "cursor-agent ls é interativo (sem saída para script). Nada é lido do disco. Opcional: discovery.cursor.exportFile.",
  },
};

export const COPILOT_DISCOVERY: ConnectorDiscovery = {
  support: {
    status: "resume_only",
    method: "Retomada (copilot --resume <id> / --continue); sem listagem headless documentada",
    resumeCommandTemplate: "copilot --resume {id}",
    notes: "Retomar por ID ainda tem falhas relatadas no CLI. Nada é lido do disco. Opcional: discovery.copilot.exportFile.",
  },
};
