/**
 * Pluggable harness connector contract.
 *
 * A "harness" is any coding agent runtime you can drive from the command line
 * (Codex, Cursor, Claude Code, Nitro, Copilot...). Butler Office never hardcodes
 * one: everything goes through this interface and the ConnectorRegistry.
 */
import type { CanonicalHook, HookExport, HookMode, HookSyncResult } from "./hooks.js";
import type { DiscoveredSession, DiscoverySupport } from "../shared/types.js";
import type { DiscoveryOptions } from "./discovery.js";

export type { CanonicalHook, HookExport, HookMode, HookSyncResult } from "./hooks.js";

export type Capability =
  | "code_edit"
  | "code_review"
  | "refactor"
  | "tests"
  | "api_backend"
  | "frontend"
  | "devops"
  | "docs"
  | "mobile_emulator"
  | "internal_integrations"
  | (string & {});

/** Pixel-art avatar description used by the web UI. */
export interface AvatarSpec {
  /** Main shirt colour (the "uniform" that identifies the harness). */
  body: string;
  /** Hair colour. */
  hair: string;
  /** Optional accent (badge, tie, bolt...). */
  accent: string;
  /** Small emoji/glyph shown in lists. */
  glyph: string;
  /** 1-2 letter badge drawn on nameplates (e.g. "NI"). */
  badge?: string;
}

export interface HealthStatus {
  ok: boolean;
  /** "cli" when the binary was found, "simulated" when we fall back. */
  mode: "cli" | "simulated";
  detail: string;
}

export interface TaskRequest {
  taskId: string;
  projectId: string;
  prompt: string;
  capabilities: Capability[];
  /** Working directory (project checkout or isolated worktree). */
  cwd?: string;
  branch?: string;
  /** Hooks this harness cannot run natively; the connector runs them around the CLI. */
  wrapperHooks?: CanonicalHook[];
  /** Optional AbortSignal to kill the running CLI process tree when stopped. */
  signal?: AbortSignal;
  /** Optional per-task execution timeout in milliseconds. */
  timeoutMs?: number;
}

export interface TaskResult {
  taskId: string;
  harness: string;
  mode: "cli" | "simulated";
  ok: boolean;
  /** Command line that was (or would have been) executed. */
  command: string;
  log: string[];
}

export interface HarnessConnector {
  readonly id: string;
  readonly name: string;
  /** Binary invoked for real runs, e.g. "codex" or "nitro". */
  readonly cliCommand: string;
  readonly capabilities: Capability[];
  /** Capabilities ONLY this harness may execute; the registry routes them here. */
  readonly exclusiveCapabilities: Capability[];
  readonly avatar: AvatarSpec;
  checkHealth(): Promise<HealthStatus>;
  runTask(task: TaskRequest): Promise<TaskResult>;
  /** Native file for hooks (e.g. ".claude/settings.json"), if any. */
  readonly hookFile?: string;
  /** How a canonical event runs on this harness. */
  hookMode(event: CanonicalHook["event"]): HookMode;
  /** Translates canonical hooks into this harness' native config (no I/O). */
  exportHooks(hooks: CanonicalHook[]): HookExport;
  /** Writes native hook config + wrapper manifest into a project/brain dir. */
  syncHooks(targetDir: string, hooks: CanonicalHook[], opts?: { dryRun?: boolean }): Promise<HookSyncResult>;
  /** What this harness can honestly tell about sessions started outside Butler (absent = blocked). */
  readonly discoverySupport?: DiscoverySupport;
  /** Read-only: lists existing sessions (metadata only). Never runs the CLI or fabricates sessions. */
  discoverSessions?(opts?: DiscoveryOptions): Promise<DiscoveredSession[]>;
}

/** Serializable view of a connector for the API / UI. */
export interface ConnectorInfo {
  id: string;
  name: string;
  cliCommand: string;
  capabilities: Capability[];
  exclusiveCapabilities: Capability[];
  avatar: AvatarSpec;
  enabled: boolean;
  hookFile?: string;
  nativeHookEvents: string[];
  /** builtin | config | brain | runtime */
  origin?: string;
  /** true for declarative (zero-code) connectors — these can be removed. */
  custom?: boolean;
  health?: HealthStatus;
}
