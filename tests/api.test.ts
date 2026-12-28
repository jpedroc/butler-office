import { describe, expect, it, beforeEach } from "vitest";
import request from "./authRequest";
import type { Express } from "express";
import { createApp } from "../src/server/app";
import { tempBrain } from "./helpers";

let app: Express;
beforeEach(async () => {
  app = createApp({ brainDir: await tempBrain(), simulate: true }).app;
});

describe("Agents API", () => {
  it("lists, creates, toggles, patches and deletes agents", async () => {
    const list = await request(app).get("/api/agents").expect(200);
    expect(list.body.map((a: { id: string }) => a.id).sort()).toEqual(["aegis-devops", "forge-backend", "mordomo", "volt-mobile"]);

    const created = await request(app).post("/api/agents").send({ name: "Pixel Front", role: "Frontend", harness: "cursor", capabilities: ["frontend"] }).expect(201);
    expect(created.body).toMatchObject({ id: "pixel-front", enabled: true, harness: "cursor" });
    await request(app).post("/api/agents").send({ name: "Pixel Front", harness: "cursor" }).expect(409);
    await request(app).post("/api/agents").send({ name: "Bad", harness: "nope" }).expect(400);
    await request(app).post("/api/agents").send({ harness: "cursor" }).expect(400);

    const toggled = await request(app).post("/api/agents/pixel-front/toggle").expect(200);
    expect(toggled.body.enabled).toBe(false);
    const patched = await request(app).patch("/api/agents/pixel-front").send({ role: "UI" }).expect(200);
    expect(patched.body).toMatchObject({ role: "UI", enabled: false });
    await request(app).delete("/api/agents/pixel-front").expect(204);
    await request(app).get("/api/agents/pixel-front").expect(404);
  });
});

describe("Skills API", () => {
  it("creates drafts and approves / archives / restores them", async () => {
    const all = await request(app).get("/api/skills").expect(200);
    expect(all.body.length).toBeGreaterThanOrEqual(2);
    const created = await request(app).post("/api/skills").send({ name: "Rodar lint", description: "antes do PR" }).expect(201);
    expect(created.body.status).toBe("draft");
    const drafts = await request(app).get("/api/skills?status=draft").expect(200);
    expect(drafts.body.map((s: { id: string }) => s.id)).toContain("rodar-lint");

    expect((await request(app).post("/api/skills/rodar-lint/approve").expect(200)).body.status).toBe("active");
    expect((await request(app).get("/api/skills?status=active").expect(200)).body.map((s: { id: string }) => s.id)).toContain("rodar-lint");
    expect((await request(app).post("/api/skills/rodar-lint/archive").expect(200)).body.status).toBe("archived");
    expect((await request(app).post("/api/skills/rodar-lint/restore").expect(200)).body.status).toBe("draft");
    await request(app).get("/api/skills?status=bogus").expect(400);
    await request(app).post("/api/skills/missing/approve").expect(404);
    await request(app).post("/api/skills").send({ name: "Vaza", body: "token ghp_abcdefghijklmnopqrstuvwxyz123456" }).expect(422);
  });
});

describe("Hooks API", () => {
  it("validates lifecycle events and toggles hooks", async () => {
    expect((await request(app).get("/api/hooks").expect(200)).body).toHaveLength(4);
    await request(app).post("/api/hooks").send({ name: "X", event: "whenever" }).expect(400);
    const h = await request(app).post("/api/hooks").send({ name: "Rodar testes", event: "postToolUse", action: "npm test" }).expect(201);
    expect(h.body).toMatchObject({ id: "rodar-testes", event: "postToolUse", enabled: true });
    expect((await request(app).post("/api/hooks/rodar-testes/toggle").expect(200)).body.enabled).toBe(false);
  });
});

describe("Gates API", () => {
  it("creates block/warn gates and toggles them", async () => {
    expect((await request(app).get("/api/gates").expect(200)).body).toHaveLength(4);
    await request(app).post("/api/gates").send({ name: "Y", mode: "maybe" }).expect(400);
    const g = await request(app).post("/api/gates").send({ name: "Avisar migrations", mode: "warn", trigger: "custom" }).expect(201);
    expect(g.body).toMatchObject({ mode: "warn", enabled: true });
    expect((await request(app).post("/api/gates/avisar-migrations/toggle").expect(200)).body.enabled).toBe(false);
  });
});

describe("Projects, delegation and connectors API", () => {
  it("creates projects, delegates and toggles connectors", async () => {
    await request(app).post("/api/projects").send({ name: "Meu App" }).expect(201);
    await request(app).post("/api/projects").send({ name: "Meu App" }).expect(409);
    const d = await request(app).post("/api/delegate").send({ projectId: "meu-app", prompt: "teste no emulador", capabilities: ["mobile_emulator"] }).expect(202);
    expect(d.body.route.harness).toBe("nitro");
    const conns = await request(app).get("/api/connectors").expect(200);
    expect(conns.body.find((c: { id: string }) => c.id === "nitro").exclusiveCapabilities).toContain("mobile_emulator");
    expect((await request(app).post("/api/connectors/copilot/toggle").expect(200)).body.enabled).toBe(false);
    await request(app).patch("/api/projects/meu-app/state").send({ expectedVersion: 0, status: "x" }).expect(409);
  });
});
