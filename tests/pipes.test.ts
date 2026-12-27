import { describe, expect, it } from "vitest";
import request from "supertest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { initBrain, DEMO_PROJECTS } from "../src/setup/initBrain";
import { STARTER_PIPES } from "../src/setup/templates";
import { createApp } from "../src/server/app";
import { seedDemo } from "../src/server/demo";
import { tempBrain } from "./helpers";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";

const P = "app-delivery-demo";
const mcp = (app: Parameters<typeof request>[0], name: string, args: Record<string, unknown>) =>
  request(app).post("/mcp").send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

describe("pipe templates", () => {
  it("seeds Entrega Completa (7) and Hotfix (4) via init-brain without overwriting user files", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "butler-pipes-"));
    await mkdir(path.join(dir, "06-Setup/pipes"), { recursive: true });
    const mine = JSON.stringify({ id: "hotfix-incidente", name: "Meu hotfix", stages: [{ name: "Só eu" }] });
    await writeFile(path.join(dir, "06-Setup/pipes/hotfix-incidente.json"), mine);
    const res = await initBrain(dir, { projects: DEMO_PROJECTS });
    expect(res.created).toContain("06-Setup/pipes/entrega-completa.json");
    expect(res.skipped).toContain("06-Setup/pipes/hotfix-incidente.json");
    expect(await readFile(path.join(dir, "06-Setup/pipes/hotfix-incidente.json"), "utf8")).toBe(mine);

    const entrega = STARTER_PIPES.find((p) => p.id === "entrega-completa")!;
    expect(entrega.stages.map((s) => s.name)).toEqual(["Planejar", "Documentar", "Codar", "Testar", "Revisar", "Preparar implantação", "Implantar"]);
    expect(entrega.stages.map((s) => s.harness)).toEqual(["claude", "cursor", "codex", "nitro", "claude", "copilot", "copilot"]);
    expect(entrega.stages.filter((s) => s.requiresApproval).map((s) => s.id)).toEqual(["implantar"]);
    const hotfix = STARTER_PIPES.find((p) => p.id === "hotfix-incidente")!;
    expect(hotfix.stages.map((s) => s.name)).toEqual(["Investigar", "Corrigir", "Testar", "Implantar"]);

    const { app } = createApp({ brainDir: dir, simulate: true });
    const list = (await request(app).get("/api/pipes").expect(200)).body;
    expect(list.map((p: { id: string }) => p.id).sort()).toEqual(["entrega-completa", "hotfix-incidente"]);
    expect(list.find((p: { id: string }) => p.id === "hotfix-incidente").name).toBe("Meu hotfix");
  });
});

describe("pipe runs", () => {
  it("routes every stage, pauses at the Implantar gate and completes after approval", async () => {
    const { app, bus } = createApp({ brainDir: await tempBrain(), simulate: true });
    const started = await request(app).post("/api/pipe-runs").send({ pipeId: "entrega-completa", projectId: P, title: "Checkout v2" }).expect(201);
    expect(started.body.stages.map((s: { harness: string }) => s.harness)).toEqual(["claude", "cursor", "codex", "nitro", "claude", "copilot", "copilot"]);
    expect(started.body.stages[0].status).toBe("running");
    await bus.pipes.settle();

    let run = (await request(app).get("/api/pipe-runs/" + started.body.id).expect(200)).body;
    expect(run.status).toBe("waiting_approval");
    expect(run.current).toBe(6);
    expect(run.stages.slice(0, 6).every((s: { status: string }) => s.status === "done")).toBe(true);
    expect(run.stages[6]).toMatchObject({ name: "Implantar", status: "waiting_approval" });

    // each executed stage is a real session in the project room, on the routed harness
    const project = await bus.projects.get(P);
    const testar = run.stages[3];
    const testarSession = project.sessions.find((s) => s.id === testar.sessionId)!;
    expect(testarSession).toMatchObject({ harness: "nitro", focus: "Testar", status: "done" });
    expect(testarSession.capabilities).toEqual(["mobile_emulator"]);
    expect(project.sessions.find((s) => s.id === run.stages[2].sessionId)!.harness).toBe("codex");

    await request(app).post("/api/pipe-runs/" + run.id + "/advance").expect(400); // gate: must approve
    await request(app).post("/api/pipe-runs/" + run.id + "/approve").expect(200);
    await bus.pipes.settle();
    run = (await request(app).get("/api/pipe-runs/" + run.id)).body;
    expect(run.status).toBe("done");
    expect(run.stages[6]).toMatchObject({ status: "done", harness: "copilot" });
    expect(run.log.join("\n")).toContain("aprovada por humano");
    const runs = (await request(app).get("/api/pipe-runs?projectId=" + P).expect(200)).body;
    expect(runs).toHaveLength(1);
  });

  it("mobile_emulator stages go to Nitro even when the template prefers another harness", async () => {
    const { bus } = createApp({ brainDir: await tempBrain(), simulate: true, pipeAutoRun: false });
    await bus.pipes.create({ name: "Emulador forçado", stages: [{ name: "Testar", harness: "codex", capability: "mobile_emulator" }] });
    const run = await bus.pipes.start({ pipeId: "emulador-forcado", projectId: P });
    expect(run.stages[0]).toMatchObject({ status: "running", harness: "nitro" });
  });

  it("rejecting the gate steps back and re-runs the previous stage", async () => {
    const { app, bus } = createApp({ brainDir: await tempBrain(), simulate: true });
    const { body } = await request(app).post("/api/pipe-runs").send({ pipeId: "hotfix-incidente", projectId: P, title: "Erro no login" }).expect(201);
    await bus.pipes.settle();
    let run = await bus.pipes.getRun(body.id);
    expect(run).toMatchObject({ status: "waiting_approval", current: 3 });

    const rejected = await request(app).post("/api/pipe-runs/" + body.id + "/reject").send({ reason: "faltou teste de regressão" }).expect(200);
    expect(rejected.body.current).toBe(2);
    expect(rejected.body.stages[3]).toMatchObject({ status: "rejected", outputSummary: "Rejeitada: faltou teste de regressão" });
    await bus.pipes.settle();
    run = await bus.pipes.getRun(body.id);
    expect(run).toMatchObject({ status: "waiting_approval", current: 3 });
    expect(run.stages[2]!.attempts).toBe(2);
  });

  it("advance finishes a running stage manually (local mode without auto-run)", async () => {
    const { bus } = createApp({ brainDir: await tempBrain(), simulate: true, pipeAutoRun: false });
    let run = await bus.pipes.start({ pipeId: "hotfix-incidente", projectId: P, title: "Lento" });
    const first = run.stages[0]!.sessionId!;
    run = await bus.pipes.advance(run.id);
    expect(run.stages[0]!.status).toBe("done");
    expect(run.stages[1]).toMatchObject({ status: "running", harness: "codex" });
    expect((await bus.findSession(first)).session.status).toBe("done");
    run = await bus.pipes.advance(run.id);
    run = await bus.pipes.advance(run.id);
    expect(run).toMatchObject({ current: 3, status: "waiting_approval" });
    await expect(bus.pipes.approve(run.id)).resolves.toMatchObject({ status: "running" });
  });

  it("seeds a lively demo: Checkout mobile v2 at 5/7 Revisar + a hotfix waiting at the gate", async () => {
    const dir = await tempBrain();
    const { bus } = createApp({ brainDir: dir, simulate: true });
    await seedDemo(bus);
    await seedDemo(bus); // idempotent
    const runs = await bus.pipes.runs();
    expect(runs).toHaveLength(3);
    const checkout = runs.find((r) => r.title === "Checkout mobile v2")!;
    expect(checkout).toMatchObject({ projectId: P, current: 4, status: "running" });
    expect(checkout.stages[4]).toMatchObject({ name: "Revisar", status: "running", harness: "claude" });
    expect((await bus.findSession(checkout.stages[4]!.sessionId!)).session.status).toBe("running");
    const hotfix = runs.find((r) => r.pipeId === "hotfix-incidente")!;
    expect(hotfix.stages[3]!.status).toBe("waiting_approval");
    expect(runs.filter((r) => r.status === "done")).toHaveLength(1);
  });
});

describe("custom pipes via API, MCP and Butler Chat", () => {
  it("creates and deletes templates via API with validation", async () => {
    const { app } = createApp({ brainDir: await tempBrain(), simulate: true });
    const created = await request(app)
      .post("/api/pipes")
      .send({ name: "Só Docs", description: "doc rápida", stages: [{ name: "Escrever", harness: "cursor", capability: "docs" }, { name: "Publicar", harness: "auto", requiresApproval: true }] })
      .expect(201);
    expect(created.body).toMatchObject({ id: "so-docs", stages: [{ id: "escrever", harness: "cursor" }, { id: "publicar", harness: "auto", requiresApproval: true }] });
    await request(app).post("/api/pipes").send({ name: "Só Docs", stages: [{ name: "x" }] }).expect(409);
    await request(app).post("/api/pipes").send({ name: "Vazio", stages: [] }).expect(400);
    await request(app).post("/api/pipes").send({ name: "Bad", stages: [{ name: "x", harness: "nope" }] }).expect(400);
    await request(app).delete("/api/pipes/so-docs").expect(204);
    await request(app).delete("/api/pipes/so-docs").expect(404);
  });

  it("create_pipe, start_pipe and approve_pipe_stage over MCP", async () => {
    const { app, bus } = createApp({ brainDir: await tempBrain(), simulate: true });
    const tools = (await request(app).post("/mcp").send({ jsonrpc: "2.0", id: 1, method: "tools/list" })).body.result.tools.map((t: { name: string }) => t.name);
    expect(tools).toEqual(expect.arrayContaining(["create_pipe", "start_pipe", "approve_pipe_stage", "list_pipes", "advance_pipe"]));
    const c = await mcp(app, "create_pipe", { name: "Mini", stages: [{ name: "Codar", harness: "codex", capability: "code_edit" }, { name: "Liberar", harness: "copilot", requiresApproval: true }] });
    expect(c.body.result.isError).toBe(false);
    const s = await mcp(app, "start_pipe", { pipeId: "mini", projectId: P, title: "feature x" });
    const runId = s.body.result.structuredContent.result.id;
    await bus.pipes.settle();
    expect((await bus.pipes.getRun(runId)).status).toBe("waiting_approval");
    const a = await mcp(app, "approve_pipe_stage", { runId });
    expect(a.body.result.isError).toBe(false);
    await bus.pipes.settle();
    expect((await bus.pipes.getRun(runId)).status).toBe("done");
    const again = await mcp(app, "approve_pipe_stage", { runId });
    expect(again.body.result.isError).toBe(true);
  });

  it("Butler Chat: 'criar pipe ...' and 'rodar pipe ...'", async () => {
    const dir = await tempBrain();
    const { app, bus } = createApp({ brainDir: dir, simulate: true });
    const created = await request(app).post("/api/chat").send({ projectId: P, message: "criar pipe Release Web: Codar @codex, Revisar @claude, Publicar @copilot com gate" }).expect(200);
    expect(created.body.created.kind).toBe("pipe");
    expect(created.body.created.item.stages).toEqual([
      expect.objectContaining({ name: "Codar", harness: "codex", requiresApproval: false }),
      expect.objectContaining({ name: "Revisar", harness: "claude" }),
      expect.objectContaining({ name: "Publicar", harness: "copilot", requiresApproval: true }),
    ]);
    expect(existsSync(path.join(dir, "06-Setup/pipes/release-web.json"))).toBe(true);

    const ran = await request(app).post("/api/chat").send({ projectId: P, message: "rodar pipe hotfix: erro 500 no login" }).expect(200);
    expect(ran.body.created).toMatchObject({ kind: "pipe_run", item: { pipeId: "hotfix-incidente", title: "erro 500 no login" } });
    expect(ran.body.reply).toContain("Hotfix");
    const r2 = await bus.chat({ projectId: P, message: "rodar pipe Release Web para landing nova" });
    expect(r2.created).toMatchObject({ kind: "pipe_run", item: { pipeId: "release-web", title: "landing nova" } });
    await request(app).post("/api/chat").send({ projectId: P, message: "rodar pipe inexistente" }).expect(400);
    await bus.pipes.settle();
  });
});
