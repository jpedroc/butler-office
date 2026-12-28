import { describe, expect, it } from "vitest";
import request from "./authRequest";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDefaultRegistry } from "../src/connectors";
import { discoverAndBootstrap } from "../src/setup/discover";
import { createApp } from "../src/server/app";
import { tempBrain } from "./helpers";

async function makeRepo(root: string, name: string, files: Record<string, string>, commits: string[]) {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "demo@example.com");
  git("config", "user.name", "Demo");
  for (const [f, c] of Object.entries(files)) await writeFile(path.join(dir, f), c);
  for (const [i, msg] of commits.entries()) {
    await writeFile(path.join(dir, "CHANGELOG.md"), "v" + i + "\n");
    git("add", "-A");
    git("commit", "-q", "-m", msg);
  }
  return dir;
}

describe("Smart Setup (discoverAndBootstrap)", () => {
  it("scans git repos, pre-fills missing notes without overwriting and proposes draft skills", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "projects-"));
    await makeRepo(root, "loja-api", { "package.json": JSON.stringify({ dependencies: { express: "4" }, devDependencies: { typescript: "5" } }) }, ["init", "feat: carrinho", "fix: total do pedido"]);
    await makeRepo(root, "app-mobile", { "pubspec.yaml": "name: app" }, ["init flutter"]);
    await mkdir(path.join(root, "not-a-repo"));

    const brain = await tempBrain();
    const mine = "# Minha nota da loja\nnão mexa\n";
    await writeFile(path.join(brain, "02-Projetos", "loja-api.md"), mine);

    const res = await discoverAndBootstrap({ brainDir: brain, projectsDir: root, registry: createDefaultRegistry({ simulate: true }), ai: false });
    expect(res.mode).toBe("heuristic");
    expect(res.runners.map((r) => r.id).sort()).toEqual(["claude", "codex", "copilot", "cursor", "nitro"]);
    expect(res.repos.map((r) => r.name).sort()).toEqual(["app-mobile", "loja-api"]);
    const loja = res.repos.find((r) => r.name === "loja-api")!;
    expect(loja.stack).toEqual(expect.arrayContaining(["Node", "TypeScript", "Express"]));
    expect(loja.branch).toBe("main");
    expect(loja.commits[0]!.subject).toBe("fix: total do pedido");
    expect(loja.commits).toHaveLength(3);
    expect(res.repos.find((r) => r.name === "app-mobile")!.stack).toContain("Flutter");

    // non-destructive
    expect(await readFile(path.join(brain, "02-Projetos", "loja-api.md"), "utf8")).toBe(mine);
    expect(res.notes.skipped).toContain("02-Projetos/loja-api.md");
    expect(res.notes.created).toContain("02-Projetos/app-mobile.md");
    const note = await readFile(path.join(brain, "02-Projetos", "app-mobile.md"), "utf8");
    expect(note).toContain("## Onde parou");
    expect(note).toContain("init flutter");
    expect(note).toContain("Flutter");

    // draft skills + recommended agents (disabled)
    expect(res.draftSkills.length).toBeGreaterThanOrEqual(2);
    expect(res.draftSkills.every((s) => s.status === "draft")).toBe(true);
    expect(res.draftSkills.map((s) => s.name)).toEqual(expect.arrayContaining(["Rodar testes Node", "Rodar app Flutter no emulador"]));
    expect(res.recommendedAgents.every((a) => !a.enabled)).toBe(true);
    expect(res.summary).toContain("2 repositório(s)");

    // re-running never duplicates nor overwrites
    const again = await discoverAndBootstrap({ brainDir: brain, projectsDir: root, registry: createDefaultRegistry({ simulate: true }), ai: false });
    expect(again.notes.created).toEqual([]);
    expect(again.draftSkills).toEqual([]);
  });

  it("exposes /api/setup/discover and /api/setup/bootstrap", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "projects-api-"));
    await makeRepo(root, "servico-py", { "requirements.txt": "flask" }, ["init"]);
    const { app } = createApp({ brainDir: await tempBrain(), simulate: true });
    const d = await request(app).post("/api/setup/discover").send({ projectsDir: root }).expect(200);
    expect(d.body.repos[0]).toMatchObject({ name: "servico-py", hasNote: false });
    expect(d.body.repos[0].stack).toContain("Python");
    const b = await request(app).post("/api/setup/bootstrap").send({ projectsDir: root, ai: false }).expect(200);
    expect(b.body.notes.created).toContain("02-Projetos/servico-py.md");
    await request(app).post("/api/setup/discover").send({ projectsDir: "/definitely/missing" }).expect(400);
    await request(app).post("/api/setup/bootstrap").send({}).expect(400);
  });
});
