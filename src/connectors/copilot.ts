import { spawn } from "node:child_process";
import { COPILOT_DISCOVERY } from "./discovery.js";
import { CliHarnessConnector, killProcessTree, resolveExecutablePath, resolveSpawnCommand } from "./base.js";
import type { HealthStatus } from "./types.js";

const NOT_INSTALLED_RE = /GitHub Copilot CLI was not found|copilot.*not installed|not recognized|command not found/i;

export function isCopilotCliAvailable(output: string, exitCode: number | null): boolean {
  if (exitCode !== 0) return false;
  if (NOT_INSTALLED_RE.test(output)) return false;
  return output.trim().length > 0;
}

async function checkCopilotHealth(cliCommand: string): Promise<HealthStatus> {
  const resolved = await resolveExecutablePath(cliCommand);
  if (!resolved) {
    return { ok: true, mode: "simulated", detail: cliCommand + " não instalado — usando simulação" };
  }
  const spec = resolveSpawnCommand(cliCommand, ["--version"], process.platform, resolved);
  return new Promise((resolve) => {
    const child = spawn(spec.command, spec.args, { stdio: ["ignore", "pipe", "pipe"], shell: false, windowsHide: true });
    let out = "";
    const timer = setTimeout(() => {
      killProcessTree(child);
      resolve({ ok: true, mode: "simulated", detail: cliCommand + " --version deu timeout — tratado como indisponível" });
    }, 5000);
    child.stdout?.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr?.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ ok: true, mode: "simulated", detail: cliCommand + " não executável — usando simulação" });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (isCopilotCliAvailable(out, code)) {
        resolve({ ok: true, mode: "cli", detail: cliCommand + " verificado (" + out.trim().split(/\r?\n/)[0] + ")" });
      } else {
        resolve({ ok: true, mode: "simulated", detail: "GitHub Copilot CLI não encontrado — desativado" });
      }
    });
  });
}

export const createCopilotConnector = (simulate?: boolean) =>
  new CliHarnessConnector({
    id: "copilot",
    name: "Copilot",
    cliCommand: "copilot",
    capabilities: ["code_edit", "devops", "tests", "docs"],
    // No native lifecycle hooks exported yet: butler-wrapper.
    avatar: { body: "#8957e5", hair: "#3a3a3a", accent: "#c9b6ff", glyph: "🟣", badge: "CP" },
    buildArgs: (t) => ["-p", t.prompt],
    discovery: COPILOT_DISCOVERY,
    customHealthCheck: checkCopilotHealth,
    simulate,
  });
