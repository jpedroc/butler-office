import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import YAML from "yaml";
import type { ButlerMode } from "../shared/types.js";

export interface ButlerPersonaConfig {
  /** External persona contract (e.g. the user's ROTOM.md). Read-only; never copied. */
  personaFile?: string;
  /** Optional fixed harness for conversation (e.g. "claude"). */
  harness?: string;
  /** Off by default: the harness is only called when explicitly allowed. */
  allowHarnessCall: boolean;
}

/** Per-harness CLI settings (e.g. harnesses.hermes.cliCommand). */
export type HarnessesConfig = Record<string, { cliCommand?: string; enabled?: boolean; timeoutMs?: number; toolsets?: string; provider?: string; model?: string }>;

export type DiscoveryConfig = Record<string, { dir?: string; exportFile?: string; limit?: number }>;

export interface ButlerConfig {
  host: string;
  port: number;
  /** "real" (default) never seeds demo data; "demo" uses the bundled demo-brain. */
  mode: ButlerMode;
  /** Shorthand for mode === "demo". */
  demo: boolean;
  /** User's second brain. In real mode it is READ-ONLY (null when not configured). */
  brainDir: string | null;
  /** Writable Butler state: logs, pipe runs, connectors, Frentes, chat history, auth token. */
  dataDir: string;
  /** Where the Office Bus keeps projects/agents/hooks/pipes: dataDir (real) or the demo brain (demo). */
  stateDir: string;
  simulate: boolean;
  connectors: unknown[];
  butler: ButlerPersonaConfig;
  discovery: DiscoveryConfig;
  /** harnesses: per-harness CLI path / enable flag / Butler timeout. */
  harnesses: HarnessesConfig;
  /** Config file actually read (if any). */
  configFile?: string;
}

export const DEFAULT_BRAIN_DIR = "demo-brain";
export const DEFAULT_DATA_DIR = ".butler-data";

/** Minimal .env loader (KEY=VALUE lines); never overrides real env vars. */
function loadDotEnv(cwd: string): void {
  const file = path.join(cwd, ".env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    const key = m[1]!;
    if (process.env[key] === undefined) process.env[key] = m[2]!.replace(/^['"]|['"]$/g, "");
  }
}

const expand = (p: string) => (p.startsWith("~") ? path.join(homedir(), p.slice(1)) : p);

interface FileConfig {
  mode?: string;
  host?: string;
  port?: number;
  brainDir?: string;
  dataDir?: string;
  simulate?: boolean;
  connectors?: unknown[];
  butler?: { personaFile?: string; harness?: string; allowHarnessCall?: boolean };
  discovery?: DiscoveryConfig;
  harnesses?: Record<string, { cliCommand?: string; enabled?: boolean; timeoutMs?: number; sessionTimeoutMs?: number; toolsets?: string; provider?: string; model?: string } | null>;
}

export function loadConfig(cwd = process.cwd()): ButlerConfig {
  loadDotEnv(cwd);
  const cfgPath = process.env.BUTLER_CONFIG ? path.resolve(cwd, expand(process.env.BUTLER_CONFIG)) : path.join(cwd, "butler-office.config.yaml");
  let file: FileConfig = {};
  const hasFile = existsSync(cfgPath);
  if (hasFile) file = (YAML.parse(readFileSync(cfgPath, "utf8")) as FileConfig) ?? {};
  const base = hasFile ? path.dirname(cfgPath) : cwd;
  const resolveP = (p: string) => path.resolve(base, expand(p));
  const demoBrain = path.resolve(cwd, DEFAULT_BRAIN_DIR);

  const brainRaw = process.env.BRAIN_DIR || file.brainDir;
  const modeRaw = process.env.BUTLER_DEMO === "1" || process.argv.includes("--demo") ? "demo" : process.env.BUTLER_MODE || file.mode;
  if (modeRaw !== undefined && modeRaw !== "real" && modeRaw !== "demo") throw new Error('mode deve ser "real" ou "demo"');
  // Demo data only when asked for explicitly (mode: demo / BUTLER_DEMO=1) or when brainDir IS the bundled demo brain.
  const mode: ButlerMode = (modeRaw as ButlerMode | undefined) ?? (brainRaw && resolveP(brainRaw) === demoBrain ? "demo" : "real");

  const brainDir = mode === "demo" ? (brainRaw ? resolveP(brainRaw) : demoBrain) : brainRaw ? resolveP(brainRaw) : null;
  const dataDir = resolveP(process.env.BUTLER_DATA_DIR || file.dataDir || path.join(cwd, DEFAULT_DATA_DIR));
  if (mode === "real" && brainDir) {
    const inside = (root: string, p: string) => p === root || p.startsWith(root + path.sep);
    if (inside(brainDir, dataDir)) throw new Error("dataDir não pode ficar dentro do brainDir: o segundo cérebro é somente leitura no modo real");
  }

  const discovery: DiscoveryConfig = {};
  for (const [id, v] of Object.entries(file.discovery ?? {})) {
    if (!v || typeof v !== "object") continue;
    discovery[id] = { ...(v.dir ? { dir: resolveP(v.dir) } : {}), ...(v.exportFile ? { exportFile: resolveP(v.exportFile) } : {}), ...(v.limit ? { limit: Number(v.limit) } : {}) };
  }
  if (process.env.BUTLER_CLAUDE_SESSIONS_DIR) discovery.claude = { ...discovery.claude, dir: resolveP(process.env.BUTLER_CLAUDE_SESSIONS_DIR) };
  if (process.env.BUTLER_CODEX_SESSIONS_DIR) discovery.codex = { ...discovery.codex, dir: resolveP(process.env.BUTLER_CODEX_SESSIONS_DIR) };

  const harnesses: HarnessesConfig = {};
  for (const [id, v] of Object.entries(file.harnesses ?? {})) {
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id)) continue;
    const o = v && typeof v === "object" ? v : {};
    const cli = typeof o.cliCommand === "string" ? o.cliCommand.trim() : "";
    harnesses[id] = {
      // Path (has a slash) -> resolved; plain name -> looked up on PATH. Never run through a shell.
      ...(cli ? { cliCommand: /[\/]/.test(cli) ? resolveP(cli) : cli } : {}),
      ...(o.enabled === false ? { enabled: false } : {}),
      ...(Number(o.timeoutMs) > 0 ? { timeoutMs: Math.min(600_000, Number(o.timeoutMs)) } : {}),
      ...(Number(o.sessionTimeoutMs) > 0 ? { sessionTimeoutMs: Math.min(900_000, Number(o.sessionTimeoutMs)) } : {}),
      ...(typeof o.toolsets === "string" && /^[A-Za-z0-9_,:-]*$/.test(o.toolsets) ? { toolsets: o.toolsets } : {}),
      // Per-invocation provider/model override (e.g. Hermes --provider nvidia -m <model>); never changes the harness config.
      ...(typeof o.provider === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(o.provider) ? { provider: o.provider } : {}),
      ...(typeof o.model === "string" && /^[A-Za-z0-9._:/@-]{1,120}$/.test(o.model) ? { model: o.model } : {}),
    };
  }
  if (process.env.BUTLER_HERMES_CLI) harnesses.hermes = { ...harnesses.hermes, cliCommand: resolveP(process.env.BUTLER_HERMES_CLI) };

  const personaRaw = process.env.BUTLER_PERSONA_FILE || file.butler?.personaFile;
  return {
    host: process.env.HOST || file.host || "127.0.0.1",
    port: Number(process.env.PORT || file.port || 4747),
    mode,
    demo: mode === "demo",
    brainDir,
    dataDir,
    stateDir: mode === "demo" ? brainDir! : dataDir,
    simulate: process.env.BUTLER_SIMULATE === "1" || file.simulate === true,
    connectors: Array.isArray(file.connectors) ? file.connectors : [],
    butler: {
      ...(personaRaw ? { personaFile: resolveP(personaRaw) } : {}),
      ...(file.butler?.harness ? { harness: String(file.butler.harness) } : {}),
      allowHarnessCall: file.butler?.allowHarnessCall === true,
    },
    discovery,
    harnesses,
    ...(hasFile ? { configFile: cfgPath } : {}),
  };
}
