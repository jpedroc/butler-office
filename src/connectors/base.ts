import { spawn } from "node:child_process";
import type { AvatarSpec, Capability, HarnessConnector, HealthStatus, TaskRequest, TaskResult } from "./types.js";

export interface CliConnectorOptions {
  id: string;
  name: string;
  cliCommand: string;
  capabilities: Capability[];
  exclusiveCapabilities?: Capability[];
  avatar: AvatarSpec;
  /** Builds argv for a task. Defaults to [prompt]. */
  buildArgs?: (task: TaskRequest) => string[];
  /** Force simulation (tests / demo). Also enabled with BUTLER_SIMULATE=1. */
  simulate?: boolean;
}

/** Returns true when an executable is resolvable on PATH. */
export function commandExists(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    const isWin = process.platform === "win32";
    const probe = spawn(isWin ? "where" : "sh", isWin ? [cmd] : ["-c", "command -v " + JSON.stringify(cmd)], {
      stdio: "ignore",
    });
    probe.on("error", () => resolve(false));
    probe.on("exit", (code) => resolve(code === 0));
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
  private readonly buildArgs: (task: TaskRequest) => string[];
  private readonly forceSimulate: boolean;

  constructor(opts: CliConnectorOptions) {
    this.id = opts.id;
    this.name = opts.name;
    this.cliCommand = opts.cliCommand;
    this.capabilities = opts.capabilities;
    this.exclusiveCapabilities = opts.exclusiveCapabilities ?? [];
    this.avatar = opts.avatar;
    this.buildArgs = opts.buildArgs ?? ((t) => [t.prompt]);
    this.forceSimulate = opts.simulate ?? false;
  }

  private simulated(): boolean {
    return this.forceSimulate || process.env.BUTLER_SIMULATE === "1";
  }

  async checkHealth(): Promise<HealthStatus> {
    if (this.simulated()) return { ok: true, mode: "simulated", detail: "simulação forçada" };
    const found = await commandExists(this.cliCommand);
    return found
      ? { ok: true, mode: "cli", detail: this.cliCommand + " encontrado no PATH" }
      : { ok: true, mode: "simulated", detail: this.cliCommand + " não instalado — usando simulação" };
  }

  async runTask(task: TaskRequest): Promise<TaskResult> {
    const args = this.buildArgs(task);
    const command = [this.cliCommand, ...args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a))].join(" ");
    const health = await this.checkHealth();
    if (health.mode === "simulated") {
      return {
        taskId: task.taskId,
        harness: this.id,
        mode: "simulated",
        ok: true,
        command,
        log: [
          "[" + this.id + "] (simulação) recebeu tarefa " + task.taskId,
          "[" + this.id + "] capacidades: " + (task.capabilities.join(", ") || "-"),
          "[" + this.id + "] executaria: " + command,
          "[" + this.id + "] concluído (simulado)",
        ],
      };
    }
    return new Promise<TaskResult>((resolve) => {
      const log: string[] = [];
      const child = spawn(this.cliCommand, args, { cwd: task.cwd, shell: false });
      child.stdout.on("data", (d: Buffer) => log.push(...d.toString().split(/\r?\n/).filter(Boolean)));
      child.stderr.on("data", (d: Buffer) => log.push(...d.toString().split(/\r?\n/).filter(Boolean)));
      child.on("error", (err) => resolve({ taskId: task.taskId, harness: this.id, mode: "cli", ok: false, command, log: [...log, String(err)] }));
      child.on("exit", (code) => resolve({ taskId: task.taskId, harness: this.id, mode: "cli", ok: code === 0, command, log }));
    });
  }
}
