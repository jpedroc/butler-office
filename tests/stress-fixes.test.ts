import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveSpawnCommand } from "../src/connectors/base";
import { isCopilotCliAvailable } from "../src/connectors/copilot";
import { createHermesConnector, hermesDelegateArgs } from "../src/connectors/hermes";
import { OfficeBus } from "../src/server/bus";
import { initBrain } from "../src/setup/initBrain";

describe("Stress-test fixes", () => {
  it("Hermes delegated session args include reasoning none and provider/model overrides", () => {
    expect(hermesDelegateArgs("oi")).toEqual(["-z", "oi", "--reasoning", "none"]);
    expect(hermesDelegateArgs("oi", { provider: "nvidia", model: "nvidia/nemotron-3.5-super-vl-120b-a12b" })).toEqual([
      "-z",
      "oi",
      "--reasoning",
      "none",
      "--ignore-user-config",
      "--provider",
      "nvidia",
      "-m",
      "nvidia/nemotron-3.5-super-vl-120b-a12b",
    ]);
    const c = createHermesConnector(false, { provider: "nvidia", model: "nvidia/x" });
    expect(c.id).toBe("hermes");
  });

  it("Windows .ps1 and .cmd spawn helpers build safe powershell/cmd argv", () => {
    expect(resolveSpawnCommand("cursor-agent", ["-p", "oi"], "win32", "C:\\Users\\x\\agent.ps1")).toEqual({
      command: "powershell.exe",
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "C:\\Users\\x\\agent.ps1", "-p", "oi"],
    });
    expect(resolveSpawnCommand("cursor-agent", ["-p", "oi"], "win32", "C:\\Users\\x\\agent.cmd")).toEqual({
      command: "cmd.exe",
      args: ["/c", "C:\\Users\\x\\agent.cmd", "-p", "oi"],
    });
    expect(resolveSpawnCommand("hermes", ["-z", "oi"], "linux", "/usr/bin/hermes")).toEqual({
      command: "/usr/bin/hermes",
      args: ["-z", "oi"],
    });
  });

  it("Copilot health treats the Windows stub message as unavailable", () => {
    expect(isCopilotCliAvailable("GitHub Copilot CLI was not found", 0)).toBe(false);
    expect(isCopilotCliAvailable("GitHub Copilot CLI was not found", 1)).toBe(false);
    expect(isCopilotCliAvailable("1.2.3", 0)).toBe(true);
  });

  it("bus.stop aborts a running delegated session process", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "butler-stop-"));
    await initBrain(dir, { projects: [], setupOnly: true });
    const script = path.join(dir, "slow-hermes.sh");
    writeFileSync(script, "#!/usr/bin/env sh\nsleep 30\necho done\n");
    chmodSync(script, 0o755);
    const bus = new OfficeBus(dir, undefined as never);
    // Use a custom registry via constructor if possible
    void bus;
    const { createDefaultRegistry, registerOptionalBuiltins } = await import("../src/connectors/index");
    const registry = createDefaultRegistry({ simulate: false });
    registerOptionalBuiltins(registry, { harnesses: { hermes: { cliCommand: script, enabled: true } }, butlerHarness: "hermes" });
    const live = new OfficeBus(dir, registry, { simulate: false });
    const project = await live.projects.create({ name: "Stop Test" });
    const started = Date.now();
    const r = await live.delegate({ projectId: project.id, prompt: "tarefa longa", harness: "hermes" });
    await new Promise((res) => setTimeout(res, 400));
    const stopped = await live.stop(r.session.id);
    expect(stopped.status).toBe("done");
    const finished = await r.done;
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(finished.status === "done" || finished.status === "error").toBe(true);
    expect(finished.log.join("\n")).toMatch(/encerrada/i);
  });
});
