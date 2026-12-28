import { existsSync } from "node:fs";
import path from "node:path";
import { BLOCKED_DISCOVERY, exportFileProvider, type ConnectorDiscovery, type DiscoveryOptions } from "./discovery.js";
import type { DiscoveredSession, DiscoverySupport } from "../shared/types.js";
import { spawn } from "node:child_process";
import type { AvatarSpec, Capability, HarnessConnector, HealthStatus, TaskRequest, TaskResult } from "./types.js";
import {
  exportHooksWith,
  hookCommand,
  syncHooksWith,
  wrapperHookTranslator,
  type CanonicalHook,
  type HookExport,
  type HookMode,
  type HookSyncResult,
  type HookTranslator,
} from "./hooks.js";

export interface CliConnectorOptions {
  id: string;
  name: string;
  cliCommand: string;
  capabilities: Capability[];
  exclusiveCapabilities?: Capability[];
  avatar: AvatarSpec;
  /** Builds argv for a task. Defaults to [prompt]. */
  buildArgs?: (task: TaskRequest) => string[];
  /** Native hook translation. Defaults to the Butler wrapper (no native hooks). */
  hookTranslator?: HookTranslator;
  /** Force simulation (tests / demo). Also enabled with BUTLER_SIMULATE=1. */
  simulate?: boolean;
  /** Existing-session discovery (defaults to blocked). */
  discovery?: ConnectorDiscovery;
}

/** Returns true when an executable is resolvable on PATH. */
export function commandExists(cmd: string): Promise<boolean> {
  // Absolute/relative paths (e.g. C:/Users/x/AppData/Local/hermes/bin/hermes.exe): check the file itself.
  if (path.isAbsolute(cmd) || /[\\/]/.test(cmd)) return Promise.resolve(existsSync(cmd));
  return new Promise((resolve) => {
    const isWin = process.platform === "win32";
    const probe = spawn(isWin ? "where" : "sh", isWin ? [cmd] : ["-c", "command -v " + JSON.stringify(cmd)], {
      stdio: "ignore",
    });
    probe.on("error", () => resolve(false));
    probe.on("exit", (code) => resolve(code === 0));
  });
}

/** Runs one shell command (used for wrapper hooks). */
function runShell(command: string, cwd?: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true });
    let out = "";
    const timer = setTimeout(() => child.kill(), 30000);
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, out: String(e) });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, out: out.trim() });
    });
  });
}

/**
 * Generic CLI-backed connector. Real runs spawn the harness binary; when the
 * binary is missing it gracefully simulates the run so routing and delegation
 * can be tested on any machine.
 */
export class CliHarnessConnector implements HarnessConnector {
  readonly id: string;
  readonly name: string;
  readonly cliCommand: string;
  readonly capabilities: Capability[];
  readonly exclusiveCapabilities: Capability[];
  readonly avatar: AvatarSpec;
  readonly hookFile?: string;
  private readonly buildArgs: (task: TaskRequest) => string[];
  private readonly translator: HookTranslator;
  private readonly forceSimulate: boolean;
  private readonly discovery: ConnectorDiscovery;

  constructor(opts: CliConnectorOptions) {
    this.id = opts.id;
    this.name = opts.name;
    this.cliCommand = opts.cliCommand;
    this.capabilities = opts.capabilities;
    this.exclusiveCapabilities = opts.exclusiveCapabilities ?? [];
    this.avatar = { ...opts.avatar, badge: opts.avatar.badge ?? opts.id.slice(0, 2).toUpperCase() };
    this.buildArgs = opts.buildArgs ?? ((t) => [t.prompt]);
    this.translator = opts.hookTranslator ?? wrapperHookTranslator;
    this.hookFile = this.translator.file;
    this.forceSimulate = opts.simulate ?? false;
    this.discovery = opts.discovery ?? BLOCKED_DISCOVERY;
  }

  get discoverySupport(): DiscoverySupport {
    return this.discovery.support;
  }

  /** Read-only listing; an exportFile (user-maintained JSON) works for any harness. */
  async discoverSessions(opts: DiscoveryOptions = {}): Promise<DiscoveredSession[]> {
    if (opts.exportFile) return exportFileProvider(this.id, this.discovery.support.resumeCommandTemplate)(opts);
    if (!this.discovery.provider || this.discovery.support.status !== "supported") return [];
    return this.discovery.provider(opts);
  }

  private simulated(): boolean {
    return this.forceSimulate || process.env.BUTLER_SIMULATE === "1";
  }

  hookMode(event: CanonicalHook["event"]): HookMode {
    return this.translator.file && this.translator.events[event] ? "native" : "butler-wrapper";
  }

  exportHooks(hooks: CanonicalHook[]): HookExport {
    return exportHooksWith(this.id, this.translator, hooks);
  }

  syncHooks(targetDir: string, hooks: CanonicalHook[], opts?: { dryRun?: boolean }): Promise<HookSyncResult> {
    return syncHooksWith(this.id, this.translator, targetDir, hooks, opts);
  }

  async checkHealth(): Promise<HealthStatus> {
    if (this.simulated()) return { ok: true, mode: "simulated", detail: "simulação forçada" };
    const found = await commandExists(this.cliCommand);
    return found
      ? { ok: true, mode: "cli", detail: this.cliCommand + " encontrado no PATH" }
      : { ok: true, mode: "simulated", detail: this.cliCommand + " não instalado — usando simulação" };
  }

  private async runWrapperHooks(task: TaskRequest, events: CanonicalHook["event"][], simulated: boolean): Promise<string[]> {
    const lines: string[] = [];
    for (const h of task.wrapperHooks ?? []) {
      if (!events.includes(h.event) || this.hookMode(h.event) !== "butler-wrapper") continue;
      if (simulated) {
        lines.push("[" + this.id + "] 🪝 wrapper (simulação) " + h.event + ": " + h.name);
        continue;
      }
      const r = await runShell(hookCommand(h), task.cwd);
      lines.push("[" + this.id + "] 🪝 wrapper " + h.event + ": " + h.name + (r.ok ? " ✓" : " ✗") + (r.out ? " — " + r.out.slice(0, 200) : ""));
    }
    return lines;
  }

  async runTask(task: TaskRequest): Promise<TaskResult> {
    const args = this.buildArgs(task);
    const command = [this.cliCommand, ...args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a))].join(" ");
    const health = await this.checkHealth();
    const simulated = health.mode === "simulated";
    const before = await this.runWrapperHooks(task, ["sessionStart"], simulated);
    if (simulated) {
      return {
        taskId: task.taskId,
        harness: this.id,
        mode: "simulated",
        ok: true,
        command,
        log: [
          ...before,
          "[" + this.id + "] (simulação) recebeu tarefa " + task.taskId,
          "[" + this.id + "] capacidades: " + (task.capabilities.join(", ") || "-"),
          "[" + this.id + "] executaria: " + command,
          ...(await this.runWrapperHooks(task, ["stop"], true)),
          "[" + this.id + "] concluído (simulado)",
        ],
      };
    }
    const res = await new Promise<TaskResult>((resolve) => {
      const log: string[] = [...before];
      const child = spawn(this.cliCommand, args, { cwd: task.cwd, shell: false });
      child.stdout.on("data", (d: Buffer) => log.push(...d.toString().split(/\r?\n/).filter(Boolean)));
      child.stderr.on("data", (d: Buffer) => log.push(...d.toString().split(/\r?\n/).filter(Boolean)));
      child.on("error", (err) => resolve({ taskId: task.taskId, harness: this.id, mode: "cli", ok: false, command, log: [...log, String(err)] }));
      child.on("exit", (code) => resolve({ taskId: task.taskId, harness: this.id, mode: "cli", ok: code === 0, command, log }));
    });
    res.log.push(...(await this.runWrapperHooks(task, [res.ok ? "stop" : "postToolUseFailure"], false)));
    return res;
  }
}
