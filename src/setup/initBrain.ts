import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  APRENDIZADOS,
  CAPABILITIES_YAML,
  CONTRATO,
  DEMO_PROJECTS,
  INDEX_README,
  STARTER_AGENTS,
  STARTER_GATES,
  STARTER_HOOKS,
  STARTER_PIPES,
  STARTER_SKILLS,
  projectNote,
  skillMarkdown,
  type ProjectSeed,
} from "./templates.js";

export interface InitResult {
  dir: string;
  created: string[];
  skipped: string[];
}

export const BRAIN_DIRS = [
  "00-Indice",
  "02-Projetos",
  "04-Reflexoes",
  "06-Setup",
  "06-Setup/agents",
  "06-Setup/hooks",
  "06-Setup/gates",
  "06-Setup/pipes",
  "06-Setup/skills/active",
  "06-Setup/skills/drafts",
  "06-Setup/skills/archived",
];

/**
 * Non-destructive second-brain + agent bootstrap.
 * Creates ONLY missing folders/files. Existing notes are never touched:
 * files are opened with the exclusive "wx" flag, so an existing path is skipped.
 */
export async function initBrain(dir: string, opts: { projects?: ProjectSeed[]; setupOnly?: boolean } = {}): Promise<InitResult> {
  const root = path.resolve(dir);
  const result: InitResult = { dir: root, created: [], skipped: [] };
  await mkdir(root, { recursive: true });
  for (const d of BRAIN_DIRS) if (!(opts.setupOnly && d === "00-Indice")) await mkdir(path.join(root, d), { recursive: true });

  const files: Array<[string, string]> = [
    ...(opts.setupOnly ? [] : ([["00-Indice/README.md", INDEX_README]] as Array<[string, string]>)),
    ["04-Reflexoes/APRENDIZADOS.md", APRENDIZADOS],
    ["06-Setup/CONTRATO.md", CONTRATO],
    ["06-Setup/capabilities.yaml", CAPABILITIES_YAML],
    ...STARTER_AGENTS.map((a): [string, string] => ["06-Setup/agents/" + a.id + ".json", JSON.stringify(a, null, 2) + "\n"]),
    ...STARTER_HOOKS.map((h): [string, string] => ["06-Setup/hooks/" + h.id + ".json", JSON.stringify(h, null, 2) + "\n"]),
    ...STARTER_GATES.map((g): [string, string] => ["06-Setup/gates/" + g.id + ".json", JSON.stringify(g, null, 2) + "\n"]),
    ...STARTER_PIPES.map((p): [string, string] => ["06-Setup/pipes/" + p.id + ".json", JSON.stringify(p, null, 2) + "\n"]),
    ...STARTER_SKILLS.map((s): [string, string] => [
      "06-Setup/skills/" + (s.status === "active" ? "active" : "drafts") + "/" + s.id + ".md",
      skillMarkdown(s),
    ]),
    ...(opts.projects ?? []).map((p): [string, string] => ["02-Projetos/" + p.id + ".md", projectNote(p)]),
  ];

  for (const [rel, contents] of files) {
    try {
      await writeFile(path.join(root, rel), contents, { flag: "wx" });
      result.created.push(rel);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") result.skipped.push(rel);
      else throw err;
    }
  }
  return result;
}

export { DEMO_PROJECTS };
