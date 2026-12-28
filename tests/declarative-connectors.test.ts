import { describe, expect, it } from "vitest";
import request from "./authRequest";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { stringify } from "yaml";
import {
  createDeclarativeConnector,
  createRegistry,
  renderArgs,
  validateConnectorDef,
  type CanonicalHook,
} from "../src/connectors";
import { createApp } from "../src/server/app";
import { tempBrain } from "./helpers";

const P = "app-delivery-demo";
const mcp = (app: Parameters<typeof request>[0], name: string, args: Record<string, unknown>) =>
  request(app).post("/mcp").send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

describe("declarative connector loader", () => {
  it("validates and normalises definitions (slug id, hex colour, badge, default args)", () => {
    const d = validateConnectorDef({ name: "Meu Harness", cliCommand: "meu-cli", capabilities: "code_edit, docs", exclusiveCapabilities: ["gpu"] });
    expect(d).toMatchObject({ id: "meu-harness", badge: "ME", argsTemplate: ["{{prompt}}"], enabled: true });
    expect(d.capabilities).toEqual(["code_edit", "docs", "gpu"]);
    expect(d.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(() => validateConnectorDef({ name: "x", cliCommand: "rm -rf /" })).toThrow(/cliCommand/);
    expect(() => validateConnectorDef({ name: "x", cliCommand: "x", color: "red" })).toThrow(/hex/);
    expect(() => validateConnectorDef({ cliCommand: "x" })).toThrow(/name/);
  });

  it("renders {{placeholders}} into separate argv entries (no shell)", () => {
    const args = renderArgs(["run", "--project", "{{projectId}}", "{{prompt}}"], {
      taskId: "t1", projectId: "p1", prompt: "fix; rm -rf /", capabilities: ["code_edit"],
    });
    expect(args).toEqual(["run", "--project", "p1", "fix; rm -rf /"]);
  });

  it("loads connectors from YAML config and from <brain>/06-Setup/connectors/*.json (brain wins)", async () => {
    const brain = await tempBrain();
    const yamlDoc = stringify({
      connectors: [
        { id: "opencode", name: "OpenCode (yaml)", cliCommand: "opencode", argsTemplate: ["run", "{{prompt}}"], capabilities: ["code_edit"], color: "#0ea5e9", badge: "OC" },
        { id: "aider", name: "Aider", cliCommand: "aider", argsTemplate: ["--message", "{{prompt}}"], capabilities: ["refactor"], enabled: false },
        { id: "codex", name: "Fake", cliCommand: "fake" },
      ],
    });
    const { parse } = await import("yaml");
    const configDefs = (parse(yamlDoc) as { connectors: unknown[] }).connectors;
    await mkdir(path.join(brain, "06-Setup/connectors"), { recursive: true });
    await writeFile(path.join(brain, "06-Setup/connectors/hermes.json"), JSON.stringify({ name: "Hermes", cliCommand: "hermes", capabilities: ["research"], exclusiveCapabilities: ["deep_research"], badge: "HM" }));
    await writeFile(path.join(brain, "06-Setup/connectors/opencode.json"), JSON.stringify({ name: "OpenCode", cliCommand: "opencode", capabilities: ["code_edit", "tests"] }));
    await writeFile(path.join(brain, "06-Setup/connectors/broken.json"), "{ nope");

    const { registry, loaded, errors } = createRegistry({ brainDir: brain, configDefs, simulate: true });
    expect(loaded.sort()).toEqual(["aider", "hermes", "opencode"]);
    expect(errors.some((e) => e.startsWith("broken.json"))).toBe(true);
    expect(errors.some((e) => e.startsWith("codex:"))).toBe(true); // built-in ids are reserved
    expect(registry.get("opencode")!.name).toBe("OpenCode"); // brain overrides yaml
    expect(registry.origin("opencode")).toBe("brain");
    expect(registry.origin("aider")).toBe("config");
    expect(registry.isEnabled("aider")).toBe(false);
    expect(registry.info("hermes")).toMatchObject({ custom: true, origin: "brain", avatar: { badge: "HM" } });
    expect(registry.info("codex")).toMatchObject({ custom: false, origin: "builtin" });
    expect(registry.route(["deep_research"]).connector.id).toBe("hermes");
    expect(await registry.get("hermes")!.checkHealth()).toMatchObject({ mode: "simulated" });
  });

  it("createApp picks up config + brain connectors at startup", async () => {
    const brain = await tempBrain();
    await mkdir(path.join(brain, "06-Setup/connectors"), { recursive: true });
    await writeFile(path.join(brain, "06-Setup/connectors/hermes.json"), JSON.stringify({ name: "Hermes", cliCommand: "hermes", capabilities: ["research"] }));
    const { app } = createApp({ brainDir: brain, simulate: true, configConnectors: [{ name: "OpenCode", cliCommand: "opencode", capabilities: ["code_edit"] }] });
    const ids = (await request(app).get("/api/connectors").expect(200)).body.map((c: { id: string }) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["codex", "cursor", "claude", "nitro", "copilot", "opencode", "hermes"]));
  });
});

describe("register / route / remove (API, MCP, chat)", () => {
  it("registers OpenCode via API preset, routes by capability, spawns a session and removes it", async () => {
    const brain = await tempBrain();
    const { app, bus } = createApp({ brainDir: brain, simulate: true, simulatedDelayMs: 10 });
    const presets = (await request(app).get("/api/connectors/presets").expect(200)).body;
    expect(presets.map((p: { id: string }) => p.id)).toEqual(["opencode", "hermes"]);

    const created = await request(app).post("/api/connectors").send({ preset: "opencode", exclusiveCapabilities: ["oc_only"] }).expect(201);
    expect(created.body).toMatchObject({ id: "opencode", name: "OpenCode", custom: true, origin: "brain", health: { mode: "simulated" }, avatar: { badge: "OC", body: "#0ea5e9" } });
    expect(JSON.parse(await readFile(path.join(brain, "06-Setup/connectors/opencode.json"), "utf8")).cliCommand).toBe("opencode");
    await request(app).post("/api/connectors").send({ preset: "opencode" }).expect(409);
    await request(app).post("/api/connectors").send({ name: "Dup", cliCommand: "dup", exclusiveCapabilities: ["oc_only"] }).expect(400);
    await request(app).post("/api/connectors").send({ name: "Bad", cliCommand: "a && b" }).expect(400);

    // routing by exclusive capability + explicit harness + handoff to the new connector
    const routed = await bus.delegate({ projectId: P, prompt: "tarefa oc", capabilities: ["oc_only"], run: false });
    expect(routed.route.harness).toBe("opencode");
    const viaCodex = await bus.delegate({ projectId: P, prompt: "docs", harness: "codex", run: false });
    const handed = await bus.handoff({ sessionId: viaCodex.session.id, toHarness: "opencode" });
    expect(handed.session.harness).toBe("opencode");

    // built-ins are protected
    await request(app).delete("/api/connectors/codex").expect(403);
    await request(app).delete("/api/connectors/opencode").expect(204);
    expect(existsSync(path.join(brain, "06-Setup/connectors/opencode.json"))).toBe(false);
    await request(app).delete("/api/connectors/opencode").expect(404);
  });

  it("registers Hermes via MCP register_connector and via Butler Chat", async () => {
    const brain = await tempBrain();
    const { app, bus } = createApp({ brainDir: brain, simulate: true });
    const tools = (await request(app).post("/mcp").send({ jsonrpc: "2.0", id: 1, method: "tools/list" })).body.result.tools.map((t: { name: string }) => t.name);
    expect(tools).toEqual(expect.arrayContaining(["register_connector", "remove_connector"]));

    const res = await mcp(app, "register_connector", { preset: "hermes", exclusiveCapabilities: ["deep_research"] });
    expect(res.body.result.isError).toBe(false);
    expect(res.body.result.structuredContent.result).toMatchObject({ id: "hermes", custom: true });
    expect((await bus.delegate({ projectId: P, prompt: "pesquisa", capabilities: ["deep_research"], run: false })).route.harness).toBe("hermes");
    const builtin = await mcp(app, "remove_connector", { id: "claude" });
    expect(builtin.body.result.isError).toBe(true);

    const chat = await request(app).post("/api/chat").send({ projectId: P, message: "plugar opencode" }).expect(200);
    expect(chat.body.created).toMatchObject({ kind: "connector", item: { id: "opencode" } });
    const custom = await bus.chat({ projectId: P, message: "criar conector Aider cli aider capacidades refactor, tests" });
    expect(custom.created).toMatchObject({ kind: "connector", item: { id: "aider", cliCommand: "aider", capabilities: ["refactor", "tests"] } });
    expect(existsSync(path.join(brain, "06-Setup/connectors/aider.json"))).toBe(true);

    // persisted: a fresh app on the same brain sees them all
    const again = createApp({ brainDir: brain, simulate: true });
    const ids = (await request(again.app).get("/api/connectors")).body.map((c: { id: string }) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["hermes", "opencode", "aider"]));
  });
});

describe("syncHooks for a declarative connector", () => {
  it("writes the Butler wrapper manifest .butler-office/hooks/<id>.wrapper.json", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hooks-custom-"));
    const oc = createDeclarativeConnector({ id: "opencode", name: "OpenCode", cliCommand: "opencode", capabilities: ["code_edit"] }, { simulate: true });
    const hooks: CanonicalHook[] = [
      { id: "ctx", name: "Contexto", event: "sessionStart", action: "ler índice", enabled: true, harnesses: "all" },
      { id: "end", name: "Fim", event: "stop", action: "checar nota", command: "npm test", enabled: true, harnesses: ["opencode"] },
      { id: "other", name: "Só cursor", event: "stop", action: "x", enabled: true, harnesses: ["cursor"] },
    ];
    const res = await oc.syncHooks(dir, hooks);
    expect(res.entries.every((e) => e.mode === "butler-wrapper")).toBe(true);
    const manifest = await readFile(path.join(dir, ".butler-office/hooks/opencode.wrapper.json"), "utf8");
    expect(manifest).toContain("ler índice");
    expect(manifest).toContain("npm test");
    expect(manifest).not.toContain("Só cursor");
  });
});
