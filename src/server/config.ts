import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import YAML from "yaml";

export interface ButlerConfig {
  host: string;
  port: number;
  /** Second-brain directory. Defaults to ./demo-brain (generic demo data). */
  brainDir: string;
  /** True when using the bundled demo brain (seeds demo projects/sessions). */
  demo: boolean;
  /** Force simulated harness runs even if CLIs are installed. */
  simulate: boolean;
  /** Declarative (zero-code) connectors from the "connectors:" list. */
  connectors: unknown[];
}

export const DEFAULT_BRAIN_DIR = "demo-brain";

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

export function loadConfig(cwd = process.cwd()): ButlerConfig {
  loadDotEnv(cwd);
  let file: Partial<{ host: string; port: number; brainDir: string; simulate: boolean; connectors: unknown[] }> = {};
  const cfgPath = path.join(cwd, "butler-office.config.yaml");
  if (existsSync(cfgPath)) file = (YAML.parse(readFileSync(cfgPath, "utf8")) as typeof file) ?? {};
  const brainRaw = process.env.BRAIN_DIR || file.brainDir || DEFAULT_BRAIN_DIR;
  const expanded = brainRaw.startsWith("~") ? path.join(homedir(), brainRaw.slice(1)) : brainRaw;
  const brainDir = path.resolve(cwd, expanded);
  return {
    host: process.env.HOST || file.host || "127.0.0.1",
    port: Number(process.env.PORT || file.port || 4747),
    brainDir,
    demo: brainDir === path.resolve(cwd, DEFAULT_BRAIN_DIR),
    simulate: process.env.BUTLER_SIMULATE === "1" || file.simulate === true,
    connectors: Array.isArray(file.connectors) ? file.connectors : [],
  };
}
