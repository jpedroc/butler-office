import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, writeFile, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { initBrain, DEMO_PROJECTS } from "../src/setup/initBrain";

describe("init-brain (non-destructive)", () => {
  it("creates the full structure in an empty folder", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "brain-empty-"));
    const res = await initBrain(dir, { projects: DEMO_PROJECTS });
    expect(res.skipped).toEqual([]);
    for (const f of [
      "00-Indice/README.md",
      "04-Reflexoes/APRENDIZADOS.md",
      "06-Setup/CONTRATO.md",
      "06-Setup/capabilities.yaml",
      "06-Setup/agents/mordomo.json",
      "06-Setup/agents/forge-backend.json",
      "06-Setup/agents/volt-mobile.json",
      "06-Setup/agents/aegis-devops.json",
      "06-Setup/hooks/session-start.json",
      "06-Setup/hooks/post-tool-use-failure.json",
      "06-Setup/hooks/pre-compact.json",
      "06-Setup/hooks/stop-stale-note.json",
      "06-Setup/gates/worktree-isolation.json",
      "06-Setup/gates/human-approval-merge-deploy.json",
      "06-Setup/gates/human-review-mined-skills.json",
      "06-Setup/gates/secret-pii-filter.json",
      "02-Projetos/app-delivery-demo.md",
    ]) {
      expect(res.created).toContain(f);
    }
    expect(await readdir(path.join(dir, "06-Setup/skills/drafts"))).toContain("rodar-emulador-android.md");
    expect(await readdir(path.join(dir, "06-Setup/skills/active"))).toContain("registrar-aprendizado.md");
  });

  it("never overwrites existing notes or configs", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "brain-existing-"));
    const mine = {
      "00-Indice/README.md": "# Meu índice pessoal\nnão mexa\n",
      "04-Reflexoes/APRENDIZADOS.md": "# Meus aprendizados\n- 2026-01-01 — algo importante\n",
      "06-Setup/CONTRATO.md": "# Meu contrato\n",
      "06-Setup/agents/mordomo.json": JSON.stringify({ id: "mordomo", name: "Meu Mordomo", harness: "claude" }),
    };
    for (const [rel, content] of Object.entries(mine)) {
      await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
      await writeFile(path.join(dir, rel), content);
    }
    const res = await initBrain(dir);
    for (const [rel, content] of Object.entries(mine)) {
      expect(await readFile(path.join(dir, rel), "utf8")).toBe(content);
      expect(res.skipped).toContain(rel);
      expect(res.created).not.toContain(rel);
    }
    expect(res.created).toContain("06-Setup/gates/secret-pii-filter.json");

    const again = await initBrain(dir);
    expect(again.created).toEqual([]);
  });
});
