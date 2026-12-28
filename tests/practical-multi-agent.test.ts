import { describe, expect, it } from "vitest";
import request from "./authRequest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/server/app";
import { seedDemo } from "../src/server/demo";
import { isolateDatabaseUrl, isolateEnv } from "../src/server/worktree";
import { parseUnifiedDiff } from "../src/server/insights";
import { tempBrain } from "./helpers";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });

async function tempRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "butler-repo-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "demo@example.com");
  git(dir, "config", "user.name", "Demo");
  await writeFile(path.join(dir, ".gitignore"), ".env\nnode_modules\n");
  await writeFile(path.join(dir, "app.js"), "export const port = process.env.PORT ?? 3000;\n");
  await writeFile(path.join(dir, ".env"), "PORT=3000\nDATABASE_URL=postgres://dev:dev@localhost:5432/loja?schema=public\nAPI_URL=http://localhost:8080\n");
  git(dir, "add", ".gitignore", "app.js");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

describe("smart worktree isolation", () => {
  it("isolates local databases only", () => {
    expect(isolateDatabaseUrl("postgres://u:p@localhost:5432/loja?schema=public", "ab12")).toBe("postgres://u:p@localhost:5432/loja_wt_ab12?schema=public");
    expect(isolateDatabaseUrl("file:./dev.db", "ab12")).toBe("file:./dev_wt_ab12.db");
    expect(isolateDatabaseUrl("postgres://u:p@db.prod.example.com:5432/loja", "ab12")).toBeNull();
    const env = isolateEnv("API=1\nDATABASE_URL=\"mysql://root@127.0.0.1/app\"\n", 3005, "x9");
    expect(env.text).toContain("PORT=3005");
    expect(env.text).toContain('DATABASE_URL="mysql://root@127.0.0.1/app_wt_x9"');
    expect(env.dbIsolated).toBe(true);
  });

  it("allocates :3001/:3002, copies an isolated .env (never committed), detects real conflicts and cleans up", async () => {
    const repo = await tempRepo();
    const { app, bus } = createApp({ brainDir: await tempBrain(), simulate: true });
    const project = (await request(app).post("/api/projects").send({ name: "Loja Local", repoPath: repo }).expect(201)).body;
    const d = (prompt: string) => bus.delegate({ projectId: project.id, prompt, capabilities: ["code_edit"], run: false });
    const s1 = (await d("ajustar checkout")).session;
    const s2 = (await d("ajustar frete")).session;
    const s3 = (await d("ajustar cupom")).session;
    expect(s1).toMatchObject({ isolated: false });
    expect(s1.assignedPort).toBeUndefined();
    expect(s2).toMatchObject({ isolated: true, assignedPort: 3001, envIsolated: true, dbIsolated: true });
    expect(s3).toMatchObject({ isolated: true, assignedPort: 3002, envIsolated: true });
    expect(s2.touchedFiles).toBeUndefined(); // real repo → git is the source of truth

    const env2 = await readFile(path.join(s2.worktree, ".env"), "utf8");
    expect(env2).toContain("PORT=3001");
    expect(env2).toContain("localhost:5432/loja_wt_" + s2.id + "?schema=public");
    expect(env2).toContain("API_URL=http://localhost:8080");
    expect(await readFile(path.join(repo, ".env"), "utf8")).toContain("PORT=3000"); // base untouched
    expect(git(s2.worktree, "status", "--porcelain")).toBe(""); // .env stays ignored
    expect(git(repo, "status", "--porcelain")).toBe(""); // .worktrees/ excluded

    // the same file edited in two worktrees → conflict, plus a real diff
    await writeFile(path.join(s2.worktree, "app.js"), "export const port = Number(process.env.PORT);\nexport const frete = true;\n");
    await writeFile(path.join(s3.worktree, "app.js"), "export const port = 4000;\n");
    await writeFile(path.join(s3.worktree, "cupom.js"), "export const cupom = 'X';\n");
    const conflicts = (await request(app).get("/api/projects/" + project.id + "/conflicts").expect(200)).body;
    expect(conflicts).toEqual([{ file: "app.js", sessions: expect.arrayContaining([expect.objectContaining({ id: s2.id }), expect.objectContaining({ id: s3.id })]) }]);
    const diff = (await request(app).get("/api/sessions/" + s3.id + "/diff").expect(200)).body;
    expect(diff.mode).toBe("git");
    expect(diff.files.map((f: { path: string }) => f.path).sort()).toEqual(["app.js", "cupom.js"]);
    expect(diff.files.find((f: { path: string }) => f.path === "cupom.js").status).toBe("added");

    const wts = (await request(app).get("/api/worktrees").expect(200)).body;
    expect(wts.filter((w: { active: boolean }) => w.active).map((w: { assignedPort: number }) => w.assignedPort).sort()).toEqual([3001, 3002]);

    await bus.stop(s2.id);
    const cleaned = (await request(app).post("/api/worktrees/cleanup").expect(200)).body;
    expect(cleaned.freedPorts).toEqual([3001]);
    expect(existsSync(s2.worktree)).toBe(false);
    expect(existsSync(s3.worktree)).toBe(true);
    expect(git(repo, "branch", "--list", s2.branch).trim()).toContain(s2.branch); // work is kept on its branch
    const s4 = (await d("ajustar pix")).session;
    expect(s4.assignedPort).toBe(3001); // freed port is reused
  });
});

describe("attention inbox", () => {
  it("aggregates pipe gates, session gates, loop warnings and conflicts across projects", async () => {
    const { app, bus } = createApp({ brainDir: await tempBrain(), simulate: true, pipeAutoRun: false });
    await seedDemo(bus);
    let run = await bus.pipes.start({ pipeId: "entrega-completa", projectId: "infra-demo", title: "Loop", maxAutoLoops: 0 });
    for (let k = 0; k < 4; k++) run = await bus.pipes.advance(run.id);
    await bus.pipes.stageFail(run.id, { reason: "achado de segurança" });

    const inbox = (await request(app).get("/api/inbox").expect(200)).body;
    const kinds = inbox.items.map((i: { kind: string }) => i.kind);
    expect(inbox.count).toBe(inbox.items.length);
    expect(kinds).toEqual(expect.arrayContaining(["pipe_gate", "session_gate", "loop_warning", "conflict"]));
    expect(inbox.items.find((i: { kind: string }) => i.kind === "pipe_gate")).toMatchObject({ projectId: "site-demo", stageId: "implantar" });
    expect(inbox.items.find((i: { kind: string }) => i.kind === "session_gate")).toMatchObject({ projectId: "infra-demo", harness: "copilot" });
    expect(inbox.items.find((i: { kind: string }) => i.kind === "loop_warning")).toMatchObject({ runId: run.id, stageId: "revisar" });
    const conflict = inbox.items.find((i: { kind: string; file?: string }) => i.kind === "conflict" && i.file === "src/lib/email.ts");
    expect(conflict).toMatchObject({ projectId: "site-demo", file: "src/lib/email.ts" });
    expect(conflict.sessionIds.length).toBeGreaterThanOrEqual(2);

    // approving from the inbox clears the item
    await request(app).post("/api/pipe-runs/" + inbox.items.find((i: { kind: string }) => i.kind === "pipe_gate").runId + "/approve").expect(200);
    const after = (await request(app).get("/api/inbox")).body;
    expect(after.items.filter((i: { kind: string }) => i.kind === "pipe_gate")).toHaveLength(0);
  });
});

describe("conflicts, diff viewer and diff comments (demo mode)", () => {
  it("flags 2 sessions touching the same file, returns a sample diff and sends comments to the agent", async () => {
    const { app, bus } = createApp({ brainDir: await tempBrain(), simulate: true });
    const P = "app-delivery-demo";
    const a = (await bus.delegate({ projectId: P, prompt: "Corrigir cálculo do checkout", focus: "Checkout", run: false })).session;
    const b = (await bus.delegate({ projectId: P, prompt: "Adicionar Pix no pagamento", focus: "Pix", run: false })).session;
    const r = (await bus.delegate({ projectId: P, prompt: "Revisar PR", capabilities: ["code_review"], run: false })).session;
    expect(a.touchedFiles).toContain("src/checkout/CheckoutScreen.tsx");
    expect(r.touchedFiles).toEqual([]); // readers never conflict
    const conflicts = (await request(app).get("/api/projects/" + P + "/conflicts").expect(200)).body;
    const c = conflicts.find((x: { file: string }) => x.file === "src/checkout/CheckoutScreen.tsx");
    expect(c.sessions.map((s: { id: string }) => s.id).sort()).toEqual([a.id, b.id].sort());

    const diff = (await request(app).get("/api/sessions/" + a.id + "/diff").expect(200)).body;
    expect(diff.mode).toBe("sample");
    const f = diff.files.find((x: { path: string }) => x.path === "src/checkout/CheckoutScreen.tsx");
    expect(f.additions).toBeGreaterThan(0);
    expect(f.deletions).toBeGreaterThan(0);
    expect(f.hunks[0].lines.some((l: { type: string; newLine?: number }) => l.type === "add" && l.newLine)).toBe(true);

    const commented = (await request(app).post("/api/sessions/" + a.id + "/comment").send({ file: f.path, line: 12, comment: "Trate o caso de carrinho vazio antes de chamar o gateway" }).expect(201)).body;
    expect(commented.comments).toEqual([expect.objectContaining({ file: f.path, line: 12 })]);
    expect(commented.task).toContain("[Review humano] src/checkout/CheckoutScreen.tsx:12: Trate o caso de carrinho vazio");
    expect(commented.log.at(-1)).toContain("💬 review em src/checkout/CheckoutScreen.tsx:12");
    await request(app).post("/api/sessions/" + a.id + "/comment").send({ file: "x", comment: "" }).expect(400);
    await request(app).post("/api/sessions/" + a.id + "/comment").send({ comment: "token ghp_abcdefghijklmnopqrstuvwxyz123456" }).expect(422);
    await request(app).get("/api/sessions/nope/diff").expect(404);
  });

  it("parses multi-file unified diffs with line numbers", () => {
    const files = parseUnifiedDiff(["diff --git a/x.ts b/x.ts", "--- a/x.ts", "+++ b/x.ts", "@@ -3,2 +3,3 @@", " a", "-b", "+c", "+d"].join("\n"));
    expect(files[0]).toMatchObject({ path: "x.ts", additions: 2, deletions: 1 });
    expect(files[0]!.hunks[0]!.lines.map((l) => l.type + (l.newLine ?? l.oldLine))).toEqual(["ctx3", "del4", "add4", "add5"]);
  });
});

describe("usage metrics + quick mode vs full pipe", () => {
  it("reports per-session/harness/pipe usage with a token-tax warning on harness switches", async () => {
    const { app, bus } = createApp({ brainDir: await tempBrain(), simulate: true });
    await seedDemo(bus);
    const m = (await request(app).get("/api/metrics").expect(200)).body;
    expect(m.totals.activeSessions).toBeGreaterThan(0);
    expect(m.totals.estimatedTokens).toBeGreaterThan(0);
    const nitro = m.harnesses.find((h: { id: string }) => h.id === "nitro");
    expect(nitro.sessions).toBeGreaterThanOrEqual(4);
    expect(nitro.quotaPct).toBeGreaterThan(0);
    const checkout = m.pipes.find((p: { title: string }) => p.title === "Checkout mobile v2");
    expect(checkout.providerSwitches).toBe(4);
    expect(checkout.tokenTaxWarning).toContain("Imposto de token: 4 trocas de harness");
    expect(m.sessions[0]).toEqual(expect.objectContaining({ durationMs: expect.any(Number), estimatedTokens: expect.any(Number) }));
  });

  it("⚡ Modo Rápido runs 1 focused session; 🗺 Pipe Completo spreads the work across harnesses", async () => {
    const { app, bus } = createApp({ brainDir: await tempBrain(), simulate: true });
    const P = "site-demo";
    const before = (await bus.projects.get(P)).sessions.length;
    const quick = (await request(app).post("/api/quick").send({ projectId: P, prompt: "Corrigir typo no rodapé" }).expect(201)).body;
    expect(quick).toMatchObject({ mode: "quick", agents: 1, session: { focus: "Rápido" } });
    await request(app).post("/api/quick").send({ projectId: P }).expect(400);
    expect((await bus.projects.get(P)).sessions.length).toBe(before + 1);

    const full = (await request(app).post("/api/pipe-runs").send({ pipeId: "entrega-completa", projectId: P, title: "Nova home" }).expect(201)).body;
    await bus.pipes.settle();
    await bus.pipes.approve(full.id); // validate the plan
    await bus.pipes.settle();
    const m = (await request(app).get("/api/metrics")).body;
    const pipe = m.pipes.find((p: { runId: string }) => p.runId === full.id);
    expect(pipe.stagesRun).toBe(7);
    expect(pipe.providerSwitches).toBeGreaterThanOrEqual(4);
    expect(pipe.tokenTaxWarning).toBeDefined();
    const quickUsage = m.sessions.find((s: { id: string }) => s.id === quick.session.id);
    expect(quickUsage.estimatedTokens).toBeLessThan(pipe.estimatedTokens);
  });
});
