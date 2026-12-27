import { describe, expect, it } from "vitest";
import { CliHarnessConnector, ConnectorRegistry, RoutingError, createDefaultRegistry } from "../src/connectors";

describe("ConnectorRegistry", () => {
  it("registers the five built-in pluggable connectors", () => {
    const reg = createDefaultRegistry({ simulate: true });
    expect(reg.list().map((c) => c.id).sort()).toEqual(["claude", "codex", "copilot", "cursor", "nitro"]);
    expect(reg.get("nitro")!.cliCommand).toBe("nitro");
  });

  it("routes exclusive capabilities to their owner (mobile_emulator → nitro), even over a preference", () => {
    const reg = createDefaultRegistry({ simulate: true });
    expect(reg.route(["mobile_emulator"]).connector.id).toBe("nitro");
    expect(reg.route(["mobile_emulator"], "codex").connector.id).toBe("nitro");
    expect(reg.route(["internal_integrations", "tests"]).connector.id).toBe("nitro");
    expect(reg.exclusiveOwner("mobile_emulator")?.id).toBe("nitro");
  });

  it("honours a preferred harness for non-exclusive capabilities", () => {
    const reg = createDefaultRegistry({ simulate: true });
    expect(reg.route(["code_review"], "claude").connector.id).toBe("claude");
    expect(reg.route(["api_backend"]).connector.id).toBe("codex");
    expect(reg.route(["devops"]).connector.id).toBe("copilot");
  });

  it("supports dynamic register / unregister / toggle", () => {
    const reg = createDefaultRegistry({ simulate: true, only: ["codex", "nitro"] });
    expect(reg.list()).toHaveLength(2);
    const custom = new CliHarnessConnector({
      id: "aider",
      name: "Aider",
      cliCommand: "aider",
      capabilities: ["code_edit", "pair_programming"],
      avatar: { body: "#000", hair: "#fff", accent: "#0f0", glyph: "🧩" },
      simulate: true,
    });
    reg.register(custom);
    expect(reg.route(["pair_programming"]).connector.id).toBe("aider");
    expect(reg.findByCapability("code_edit").map((c) => c.id)).toContain("aider");
    expect(() => reg.register(custom)).toThrow(/already registered/);
    expect(reg.unregister("aider")).toBe(true);
    expect(() => reg.route(["pair_programming"])).toThrow(RoutingError);

    reg.setEnabled("nitro", false);
    expect(() => reg.route(["mobile_emulator"])).toThrow(/disabled/);
    reg.setEnabled("nitro", true);
    expect(reg.route(["mobile_emulator"]).connector.id).toBe("nitro");
  });

  it("rejects a second owner for the same exclusive capability", () => {
    const reg = createDefaultRegistry({ simulate: true });
    const rogue = new CliHarnessConnector({
      id: "rogue",
      name: "Rogue",
      cliCommand: "rogue",
      capabilities: ["mobile_emulator"],
      exclusiveCapabilities: ["mobile_emulator"],
      avatar: { body: "#000", hair: "#000", accent: "#000", glyph: "?" },
    });
    expect(() => reg.register(rogue)).toThrow(/already exclusive to nitro/);
  });

  it("falls back to simulation when the CLI is not installed", async () => {
    const reg = new ConnectorRegistry();
    reg.register(
      new CliHarnessConnector({
        id: "ghost",
        name: "Ghost",
        cliCommand: "definitely-not-installed-butler-cli",
        capabilities: ["code_edit"],
        avatar: { body: "#000", hair: "#000", accent: "#000", glyph: "?" },
      }),
    );
    const c = reg.get("ghost")!;
    expect((await c.checkHealth()).mode).toBe("simulated");
    const res = await c.runTask({ taskId: "t1", projectId: "p", prompt: "hello world", capabilities: ["code_edit"] });
    expect(res).toMatchObject({ ok: true, mode: "simulated", harness: "ghost" });
    expect(res.command).toContain("definitely-not-installed-butler-cli");
  });

  it("builds the nitro CLI invocation with capabilities", async () => {
    const reg = createDefaultRegistry({ simulate: true });
    const res = await reg.get("nitro")!.runTask({ taskId: "t2", projectId: "p", prompt: "smoke", capabilities: ["mobile_emulator"] });
    expect(res.command).toBe("nitro run --task smoke --cap mobile_emulator");
  });
});
