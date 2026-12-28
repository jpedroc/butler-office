import { describe, expect, it } from "vitest";
import request from "./authRequest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createDefaultRegistry } from "../src/connectors";
import { GateBlockedError, OfficeBus, inferCapabilities } from "../src/server/bus";
import { ConflictError } from "../src/server/store";
import { createApp } from "../src/server/app";
import { tempBrain } from "./helpers";

const P = "app-delivery-demo";

async function newBus() {
  const dir = await tempBrain();
  return { dir, bus: new OfficeBus(dir, createDefaultRegistry({ simulate: true })) };
}

describe("Office Bus delegation", () => {
  it("delegates mobile_emulator to nitro and persists the session", async () => {
    const { bus } = await newBus();
    const r = await bus.delegate({ projectId: P, prompt: "Testar checkout", capabilities: ["mobile_emulator"], harness: "codex" });
    expect(r.route.harness).toBe("nitro");
    expect(r.route.reason).toContain("exclusivo");
    expect(r.session.status).toBe("running");
    const finished = await r.done;
    expect(finished.status).toBe("done");
    expect(finished.log.join("\n")).toContain("nitro run");
    const project = await bus.projects.get(P);
    expect(project.sessions.find((s) => s.id === r.session.id)?.status).toBe("done");
    expect(project.version).toBeGreaterThanOrEqual(2);
  });

  it("isolates parallel writers in their own worktree/branch, readers share", async () => {
    const { bus } = await newBus();
    const a = await bus.delegate({ projectId: P, prompt: "API", capabilities: ["api_backend"], run: false });
    const b = await bus.delegate({ projectId: P, prompt: "emulador", capabilities: ["mobile_emulator"], run: false });
    const c = await bus.delegate({ projectId: P, prompt: "revisar", capabilities: ["code_review"], harness: "claude", run: false });
    expect(a.session.isolated).toBe(false);
    expect(b.session.isolated).toBe(true);
    expect(b.session.branch).toBe("butler/nitro/" + b.session.id);
    expect(c.session.isolated).toBe(false);
    expect(new Set([a.session.desk, b.session.desk, c.session.desk]).size).toBe(3);
    const project = await bus.projects.get(P);
    expect(project.sessions.filter((s) => s.status === "running").map((s) => s.harness).sort()).toEqual(["claude", "codex", "nitro"]);
  });

  it("rejects stale optimistic-lock updates and never loses concurrent writes", async () => {
    const { bus } = await newBus();
    const p0 = await bus.projects.get(P);
    const p1 = await bus.projects.update(P, p0.version, () => ({ status: "active" }));
    expect(p1.version).toBe(p0.version + 1);
    await expect(bus.projects.update(P, p0.version, () => ({ status: "stale" }))).rejects.toBeInstanceOf(ConflictError);
    expect((await bus.projects.get(P)).status).toBe("active");

    await Promise.all(Array.from({ length: 8 }, (_, i) => bus.delegate({ projectId: P, prompt: "tarefa " + i, capabilities: ["code_review"], run: false })));
    const after = await bus.projects.get(P);
    expect(after.sessions).toHaveLength(8);
    expect(after.version).toBe(p1.version + 8);
  });

  it("holds merge/deploy behind the human approval gate", async () => {
    const { bus } = await newBus();
    const r = await bus.delegate({ projectId: "infra-demo", prompt: "Fazer deploy em produção", capabilities: ["devops"] });
    expect(r.session.status).toBe("waiting");
    const { session, done } = await bus.approve(r.session.id);
    expect(session.status).toBe("running");
    expect((await done).status).toBe("done");
  });

  it("blocks secrets with the secret/PII gate", async () => {
    const { bus } = await newBus();
    await expect(bus.delegate({ projectId: P, prompt: "use a chave sk-abcdefghijklmnopqrstuv" })).rejects.toBeInstanceOf(GateBlockedError);
  });

  it("hands off keeping branch/worktree and protects exclusive capabilities", async () => {
    const { bus } = await newBus();
    const first = await bus.delegate({ projectId: P, prompt: "API", capabilities: ["api_backend"], run: false });
    const h = await bus.handoff({ sessionId: first.session.id, toHarness: "claude", note: "revisar" });
    expect(h.session.branch).toBe(first.session.branch);
    expect(h.session.harness).toBe("claude");
    await h.done;
    const p = await bus.projects.get(P);
    expect(p.sessions.find((s) => s.id === first.session.id)?.status).toBe("handoff");

    const nitro = await bus.delegate({ projectId: P, prompt: "emulador", capabilities: ["mobile_emulator"], run: false });
    await expect(bus.handoff({ sessionId: nitro.session.id, toHarness: "codex" })).rejects.toThrow(/exclusivo de nitro/);
  });

  it("chat infers capabilities and logs learnings append-only", async () => {
    const { bus, dir } = await newBus();
    expect(inferCapabilities("testar no emulador android")).toEqual(["mobile_emulator"]);
    const r = await bus.chat({ projectId: P, message: "testar o checkout no emulador" });
    expect(r.reply).toContain("nitro");
    const before = await readFile(path.join(dir, "04-Reflexoes", "APRENDIZADOS.md"), "utf8");
    await bus.logLearning("worktree evita conflito");
    const after = await readFile(path.join(dir, "04-Reflexoes", "APRENDIZADOS.md"), "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(after).toContain("worktree evita conflito");
  });
});

describe("Office Bus MCP endpoint (/mcp JSON-RPC 2.0)", () => {
  it("initializes, lists tools and delegates via tools/call", async () => {
    const dir = await tempBrain();
    const { app } = createApp({ brainDir: dir, simulate: true });
    const init = await request(app).post("/mcp").send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(init.body.result.serverInfo.name).toBe("butler-office-bus");
    const notif = await request(app).post("/mcp").send({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notif.status).toBe(202);
    const list = await request(app).post("/mcp").send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = list.body.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(["delegate_task", "handoff", "update_project_status", "propose_skill", "log_learning"]));
    const call = await request(app)
      .post("/mcp")
      .send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "delegate_task", arguments: { projectId: P, prompt: "rodar no emulador", capabilities: ["mobile_emulator"] } } });
    expect(call.body.result.isError).toBe(false);
    expect(call.body.result.structuredContent.result.route.harness).toBe("nitro");
    const stale = await request(app)
      .post("/mcp")
      .send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "update_project_status", arguments: { projectId: P, expectedVersion: 0, status: "x" } } });
    expect(stale.body.result.isError).toBe(true);
    const unknown = await request(app).post("/mcp").send({ jsonrpc: "2.0", id: 5, method: "nope" });
    expect(unknown.body.error.code).toBe(-32601);
  });
});
