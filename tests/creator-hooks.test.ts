import { describe, expect, it } from "vitest";
import request from "./authRequest";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDefaultRegistry, type CanonicalHook } from "../src/connectors";
import { OfficeBus } from "../src/server/bus";
import { createApp } from "../src/server/app";
import { tempBrain } from "./helpers";

const call = (app: Parameters<typeof request>[0], name: string, args: Record<string, unknown>) =>
  request(app).post("/mcp").send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

describe("Butler as creator (MCP)", () => {
  it("creates agents, draft skills, targeted hooks and gates via /mcp", async () => {
    const dir = await tempBrain();
    const { app, bus } = createApp({ brainDir: dir, simulate: true });
    const tools = (await request(app).post("/mcp").send({ jsonrpc: "2.0", id: 1, method: "tools/list" })).body.result.tools.map((t: { name: string }) => t.name);
    expect(tools).toEqual(expect.arrayContaining(["create_agent", "create_skill", "create_hook", "create_gate", "sync_hooks"]));

    const agent = await call(app, "create_agent", { name: "Pixel Front", role: "Frontend", capabilities: ["frontend"] });
    expect(agent.body.result.structuredContent.result).toMatchObject({ id: "pixel-front", harness: "cursor" });

    const skill = await call(app, "create_skill", { name: "Rodar lint", description: "antes do PR" });
    expect(skill.body.result.structuredContent.result.status).toBe("draft");

    const hook = await call(app, "create_hook", { name: "Lint no fim", event: "stop", action: "npm run lint", harnesses: ["claude", "cursor"] });
    expect(hook.body.result.structuredContent.result).toMatchObject({ event: "stop", harnesses: ["claude", "cursor"] });
    const bad = await call(app, "create_hook", { name: "X", harnesses: ["nope"] });
    expect(bad.body.result.isError).toBe(true);

    const gate = await call(app, "create_gate", { name: "Avisar migrations", mode: "warn" });
    expect(gate.body.result.structuredContent.result).toMatchObject({ mode: "warn", enabled: true });

    expect((await bus.skills.list("draft")).map((s) => s.id)).toContain("rodar-lint");
    expect((await bus.hooks.get("lint-no-fim")).harnesses).toEqual(["claude", "cursor"]);
  });
});

describe("Butler as creator (Chat do Mordomo)", () => {
  it("understands 'criar skill/hook/gate/agente ...'", async () => {
    const bus = new OfficeBus(await tempBrain(), createDefaultRegistry({ simulate: true }));
    const s = await bus.chat({ projectId: "site-demo", message: "criar skill Checar acessibilidade: rodar axe nas páginas" });
    expect(s.reply).toContain("rascunho");
    expect((await bus.skills.get("checar-acessibilidade")).status).toBe("draft");

    const h = await bus.chat({ projectId: "site-demo", message: "criar hook Rodar lint no stop para claude e cursor: npm run lint" });
    expect(h.reply).toContain("claude, cursor");
    expect(await bus.hooks.get("rodar-lint")).toMatchObject({ event: "stop", harnesses: ["claude", "cursor"], action: "npm run lint" });

    const h2 = await bus.chat({ projectId: "site-demo", message: "criar hook Avisar falha: registrar aprendizado" });
    expect(await bus.hooks.get("avisar-falha")).toMatchObject({ event: "postToolUseFailure", harnesses: "all" });

    const g = await bus.chat({ projectId: "site-demo", message: "criar gate Migrations que avisa: revisar migrations de banco" });
    expect(g.reply).toContain("Avisa");
    expect((await bus.gates.get("migrations")).mode).toBe("warn");

    const a = await bus.chat({ projectId: "site-demo", message: "criar agente Sentinela com claude: revisar PRs" });
    expect(a.reply).toContain("claude");
    expect(await bus.agents.get("sentinela")).toMatchObject({ harness: "claude", capabilities: ["code_review"] });
    expect(h2.reply).toContain("todos");
  });
});

const HOOKS: CanonicalHook[] = [
  { id: "ctx", name: "Contexto", event: "sessionStart", action: "ler índice", enabled: true, harnesses: "all" },
  { id: "fail", name: "Falha", event: "postToolUseFailure", action: "registrar", enabled: true, harnesses: "all" },
  { id: "compact", name: "Compactar", event: "preCompact", action: "salvar estado", enabled: true, harnesses: ["claude", "cursor"] },
  { id: "edit", name: "Após editar", event: "postToolUse", action: "formatar", command: "npm run format", enabled: true, harnesses: ["cursor"] },
  { id: "end", name: "Fim", event: "stop", action: "checar nota", enabled: true, harnesses: "all" },
  { id: "only-nitro", name: "Emulador", event: "sessionStart", action: "subir emulador", enabled: true, harnesses: ["nitro"] },
  { id: "off", name: "Desligado", event: "stop", action: "x", enabled: false, harnesses: "all" },
];

describe("syncHooks translation per connector", () => {
  it("claude → .claude/settings.json (SessionStart, PostToolUseFailure, PreCompact, Stop), keeping user settings", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hooks-claude-"));
    await mkdir(path.join(dir, ".claude"), { recursive: true });
    await writeFile(
      path.join(dir, ".claude/settings.json"),
      JSON.stringify({ model: "x", hooks: { Stop: [{ matcher: "", hooks: [{ type: "command", command: "echo mine" }] }] } }),
    );
    const claude = createDefaultRegistry({ simulate: true }).get("claude")!;
    const res = await claude.syncHooks(dir, HOOKS);
    const json = JSON.parse(await readFile(path.join(dir, ".claude/settings.json"), "utf8"));
    expect(json.model).toBe("x");
    expect(Object.keys(json.hooks).sort()).toEqual(["PostToolUseFailure", "PreCompact", "SessionStart", "Stop"]);
    expect(json.hooks.Stop).toHaveLength(2);
    expect(JSON.stringify(json.hooks.Stop)).toContain("echo mine");
    expect(JSON.stringify(json)).not.toContain("only-nitro");
    expect(JSON.stringify(json)).not.toContain("butler-office:off");
    expect(res.entries.every((e) => e.mode === "native")).toBe(true);

    // idempotent: re-sync does not duplicate Butler entries
    await claude.syncHooks(dir, HOOKS);
    const again = JSON.parse(await readFile(path.join(dir, ".claude/settings.json"), "utf8"));
    expect(again.hooks.Stop).toHaveLength(2);
    expect(again.hooks.SessionStart).toHaveLength(1);
  });

  it("cursor → .cursor/hooks.json (sessionStart, afterFileEdit, stop) + wrapper for the rest", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hooks-cursor-"));
    const res = await createDefaultRegistry({ simulate: true }).get("cursor")!.syncHooks(dir, HOOKS);
    const json = JSON.parse(await readFile(path.join(dir, ".cursor/hooks.json"), "utf8"));
    expect(json.version).toBe(1);
    expect(Object.keys(json.hooks).sort()).toEqual(["afterFileEdit", "sessionStart", "stop"]);
    expect(json.hooks.afterFileEdit[0].command).toContain("npm run format");
    const wrapper = res.entries.filter((e) => e.mode === "butler-wrapper").map((e) => e.event).sort();
    expect(wrapper).toEqual(["postToolUseFailure", "preCompact"]);
    const manifest = JSON.parse(await readFile(path.join(dir, ".butler-office/hooks/cursor.wrapper.json"), "utf8"));
    expect(manifest.hooks).toHaveLength(2);
  });

  it("nitro, copilot and codex fall back to the Butler wrapper", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hooks-wrap-"));
    const reg = createDefaultRegistry({ simulate: true });
    for (const id of ["nitro", "copilot", "codex"]) {
      const r = await reg.get(id)!.syncHooks(dir, HOOKS);
      expect(r.nativeFile).toBeUndefined();
      expect(r.entries.every((e) => e.mode === "butler-wrapper")).toBe(true);
      expect(existsSync(path.join(dir, ".butler-office/hooks/" + id + ".wrapper.json"))).toBe(true);
    }
    const nitro = JSON.parse(await readFile(path.join(dir, ".butler-office/hooks/nitro.wrapper.json"), "utf8"));
    expect(nitro.hooks.map((h: { id: string }) => h.id)).toContain("only-nitro");
    const copilot = JSON.parse(await readFile(path.join(dir, ".butler-office/hooks/copilot.wrapper.json"), "utf8"));
    expect(copilot.hooks.map((h: { id: string }) => h.id)).not.toContain("only-nitro");
    expect(existsSync(path.join(dir, ".claude"))).toBe(false);
  });

  it("wrapper hooks run around the simulated CLI and POST /api/hooks/sync reports native vs wrapper", async () => {
    const brain = await tempBrain();
    const { app, bus } = createApp({ brainDir: brain, simulate: true });
    const r = await bus.delegate({ projectId: "site-demo", prompt: "x", harness: "nitro", focus: "Back" });
    expect((await r.done).log.join("\n")).toContain("wrapper (simulação) sessionStart");

    const target = await mkdtemp(path.join(os.tmpdir(), "hooks-api-"));
    const res = await request(app).post("/api/hooks/sync").send({ dir: target, harnesses: ["claude", "nitro"] }).expect(200);
    expect(res.body.results.map((x: { harness: string }) => x.harness)).toEqual(["claude", "nitro"]);
    expect(res.body.results[0].written).toContain(".claude/settings.json");
    expect(res.body.results[1].entries.every((e: { mode: string }) => e.mode === "butler-wrapper")).toBe(true);
    await request(app).post("/api/hooks/sync").send({ dir: target, harnesses: ["nope"] }).expect(400);
    await request(app).post("/api/hooks").send({ name: "Z", event: "stop", harnesses: ["nope"] }).expect(400);
  });
});
