import { existsSync } from "node:fs";
import path from "node:path";
import { BLOCKED_DISCOVERY, exportFileProvider, type ConnectorDiscovery, type DiscoveryOptions } from "./discovery.js";
import type { DiscoveredSession, DiscoverySupport } from "../shared/types.js";
import { spawn, type ChildProcess } from "node:child_process";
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

export const DEFAULT_TASK_TIMEOUT_MS = 240_000;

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
  /** Default execution timeout (ms) for real CLI tasks. */
  timeoutMs?: number;
  /** Optional custom health check (e.g. verify --version output for CLI stubs). */
  customHealthCheck?: (cliCommand: string) => Promise<HealthStatus>;
}

/**
 * Wraps Windows script executables (.ps1 / .cmd / .bat) so spawn(..., { shell: false })
 * never throws ENOENT and never invokes an interpolated shell command string.
 */
export function resolveSpawnCommand(
  cliCommand: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  resolvedPath?: string | null,
): { command: string; args: string[] } {
  const target = resolvedPath || cliCommand;
  if (platform === "win32") {
    if (/\.ps1$/i.test(target)) {
      return {
        command: "powershell.exe",
        args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", target, ...args],
      };
    }
    if (/\.(cmd|bat)$/i.test(target)) {
      return {
        command: "cmd.exe",
        args: ["/c", target, ...args],
      };
    }
  }
  return { command: target, args };
}

/** Resolves an executable path on PATH (or checks an absolute/relative path directly). */
export function resolveExecutablePath(cmd: string): Promise<string | null> {
  if (path.isAbsolute(cmd) || /[\\/]/.test(cmd)) {
    return Promise.resolve(existsSync(cmd) ? cmd : null);
  }
  return new Promise((resolve) => {
    const isWin = process.platform === "win32";
    const probe = spawn(isWin ? "where" : "sh", isWin ? [cmd] : ["-c", "command -v " + JSON.stringify(cmd)], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    let out = "";
    probe.stdout?.on("data", (d: Buffer) => (out += d.toString()));
    probe.on("error", () => resolve(null));
    probe.on("exit", (code) => {
      if (code !== 0) return resolve(null);
      const lines = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && existsSync(l));
      if (!lines.length) return resolve(out.trim().split(/\r?\n/)[0]?.trim() || null);
      if (isWin) {
        const preferred =
          lines.find((l) => /\.exe$/i.test(l)) ??
          lines.find((l) => /\.(cmd|bat)$/i.test(l)) ??
          lines.find((l) => /\.ps1$/i.test(l)) ??
          lines[0]!;
        return resolve(preferred);
      }
      resolve(lines[0]!);
    });
  });
}

/** Returns true when an executable is resolvable on PATH. */
export async function commandExists(cmd: string): Promise<boolean> {
  return (await resolveExecutablePath(cmd)) !== null;
}

/** Kills a child process and its descendants cleanly across Windows and POSIX. */
export function killProcessTree(child: ChildProcess, platform: NodeJS.Platform = process.platform): void {
  const pid = child.pid;
  if (!pid) {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already exited */
    }
    return;
  }
  if (platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        shell: false,
        windowsHide: true,
      });
      killer.on("error", () => undefined);
    } catch {
      /* ignore */
    }
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    try {
      if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  }, 500).unref();
}


/** Decode CLI bytes as UTF-8; if that yields replacement chars, fall back to Windows-1252. */
export function decodeCliOutput(buf: Buffer): string {
  const utf8 = new TextDecoder("utf-8").decode(buf);
  if (!utf8.includes("\uFFFD")) return utf8;
  try {
    return new TextDecoder("windows-1252").decode(buf);
  } catch {
    return utf8;
  }
}

/** Runs one shell command (used for wrapper hooks). */
function runShell(command: string, cwd?: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => killProcessTree(child), 30000);
    child.stdout.on("data", (d: Buffer) => chunks.push(d));
    child.stderr.on("data", (d: Buffer) => chunks.push(d));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, out: String(e) });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, out: decodeCliOutput(Buffer.concat(chunks)).trim() });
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
  private readonly timeoutMs: number;
  private readonly customHealthCheck?: (cliCommand: string) => Promise<HealthStatus>;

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
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
    this.customHealthCheck = opts.customHealthCheck;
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
    if (this.customHealthCheck) return this.customHealthCheck(this.cliCommand);
    const found = await resolveExecutablePath(this.cliCommand);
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
    const resolved = await resolveExecutablePath(this.cliCommand);
    const spec = resolveSpawnCommand(this.cliCommand, args, process.platform, resolved);
    const timeoutMs = task.timeoutMs ?? this.timeoutMs;
    const res = await new Promise<TaskResult>((resolve) => {
      const log: string[] = [...before];
      let settled = false;
      let timedOut = false;
      let aborted = false;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      const finish = (ok: boolean, extra?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        task.signal?.removeEventListener("abort", onAbort);
        for (const buf of [Buffer.concat(stdoutChunks), Buffer.concat(stderrChunks)]) {
          log.push(...decodeCliOutput(buf).replace(/\u001b\[[0-9;]*m/g, "").split(/\r?\n/).filter(Boolean));
        }
        if (extra) log.push(extra);
        resolve({ taskId: task.taskId, harness: this.id, mode: "cli", ok, command, log });
      };
      if (task.signal?.aborted) {
        finish(false, "⏹ Sessão encerrada antes de iniciar o processo.");
        return;
      }
      const child = spawn(spec.command, spec.args, {
        cwd: task.cwd,
        shell: false,
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", NO_COLOR: "1" },
      });
      child.stdin?.end();
      const onAbort = () => {
        aborted = true;
        killProcessTree(child);
        finish(false, "⏹ Processo encerrado manualmente.");
      };
      task.signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
        finish(false, "⏱️ Timeout após " + timeoutMs + " ms — processo encerrado.");
      }, timeoutMs);
      child.stdout?.on("data", (d: Buffer) => stdoutChunks.push(d));
      child.stderr?.on("data", (d: Buffer) => stderrChunks.push(d));
      child.on("error", (err) => finish(false, String(err)));
      child.on("exit", (code) => {
        if (timedOut || aborted) return;
        finish(code === 0);
      });
    });
    res.log.push(...(await this.runWrapperHooks(task, [res.ok ? "stop" : "postToolUseFailure"], false)));
    return res;
  }
}
