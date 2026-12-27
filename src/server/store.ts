import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { withFileLock } from "./lock.js";
import { skillMarkdown } from "../setup/templates.js";
import type { Project, Session, Skill, SkillStatus } from "../shared/types.js";

export class NotFoundError extends Error {}
export class ConflictError extends Error {}
export class ValidationError extends Error {}

export const slugify = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "item";

async function atomicWrite(file: string, contents: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + "." + Date.now() + ".tmp";
  await writeFile(tmp, contents);
  await rename(tmp, file);
}

/** One JSON (or YAML) file per entity inside a folder, e.g. 06-Setup/agents/*.json */
export class JsonDirStore<T extends { id: string; enabled: boolean }> {
  constructor(private readonly dir: string, private readonly normalize: (raw: Partial<T> & { id: string }) => T) {}

  async list(): Promise<T[]> {
    if (!existsSync(this.dir)) return [];
    const names = (await readdir(this.dir)).filter((n) => /\.(json|ya?ml)$/.test(n)).sort();
    const out: T[] = [];
    for (const n of names) {
      const raw = await readFile(path.join(this.dir, n), "utf8");
      const data = (n.endsWith(".json") ? JSON.parse(raw) : YAML.parse(raw)) as Partial<T>;
      out.push(this.normalize({ ...data, id: data.id ?? n.replace(/\.(json|ya?ml)$/, "") }));
    }
    return out;
  }

  async get(id: string): Promise<T> {
    const item = (await this.list()).find((x) => x.id === id);
    if (!item) throw new NotFoundError("Não encontrado: " + id);
    return item;
  }

  async create(input: Partial<T> & { name?: string }): Promise<T> {
    const id = input.id ? slugify(input.id) : slugify(input.name ?? "item");
    const item = this.normalize({ ...input, id });
    const file = path.join(this.dir, id + ".json");
    await mkdir(this.dir, { recursive: true });
    try {
      await writeFile(file, JSON.stringify(item, null, 2) + "\n", { flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new ConflictError("Já existe: " + id);
      throw err;
    }
    return item;
  }

  async update(id: string, patch: Partial<T>): Promise<T> {
    const file = this.fileFor(id);
    return withFileLock(file, async () => {
      const current = await this.get(id);
      const next = this.normalize({ ...current, ...patch, id });
      await atomicWrite(file, file.endsWith(".json") ? JSON.stringify(next, null, 2) + "\n" : YAML.stringify(next));
      return next;
    });
  }

  async remove(id: string): Promise<void> {
    const file = this.fileFor(id);
    if (!existsSync(file)) throw new NotFoundError("Não encontrado: " + id);
    await rm(file);
  }

  private fileFor(id: string): string {
    for (const ext of [".json", ".yaml", ".yml"]) {
      const f = path.join(this.dir, id + ext);
      if (existsSync(f)) return f;
    }
    return path.join(this.dir, id + ".json");
  }
}

const SKILL_DIRS: Record<SkillStatus, string> = { active: "active", draft: "drafts", archived: "archived" };

function parseFrontmatter(md: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(md);
  if (!m) return { meta: {}, body: md };
  const meta = (YAML.parse(m[1]!) as Record<string, string>) ?? {};
  return { meta, body: m[2]!.replace(/^\r?\n/, "") };
}

/** Skills are Markdown files with frontmatter in skills/{active,drafts,archived}. */
export class SkillStore {
  constructor(private readonly root: string) {}

  async list(status?: SkillStatus): Promise<Skill[]> {
    const out: Skill[] = [];
    for (const st of Object.keys(SKILL_DIRS) as SkillStatus[]) {
      if (status && st !== status) continue;
      const dir = path.join(this.root, SKILL_DIRS[st]);
      if (!existsSync(dir)) continue;
      for (const n of (await readdir(dir)).sort()) {
        let file = path.join(dir, n);
        let id = n.replace(/\.md$/, "");
        if (!n.endsWith(".md")) {
          // folder-style skill: <id>/SKILL.md
          const nested = path.join(file, "SKILL.md");
          if (!existsSync(nested)) continue;
          file = nested;
          id = n;
        }
        const { meta, body } = parseFrontmatter(await readFile(file, "utf8"));
        out.push({ id, name: meta.name ?? id, description: meta.description ?? "", source: meta.source, status: st, body });
      }
    }
    return out;
  }

  async get(id: string): Promise<Skill> {
    const s = (await this.list()).find((x) => x.id === id);
    if (!s) throw new NotFoundError("Skill não encontrada: " + id);
    return s;
  }

  /** New skills always start as drafts (human review gate). */
  async create(input: { name: string; description?: string; body?: string; source?: string }): Promise<Skill> {
    if (!input.name?.trim()) throw new ValidationError("name é obrigatório");
    const id = slugify(input.name);
    if ((await this.list()).some((s) => s.id === id)) throw new ConflictError("Skill já existe: " + id);
    const skill: Skill = { id, name: input.name.trim(), description: input.description ?? "", source: input.source, status: "draft", body: input.body ?? "" };
    const file = path.join(this.root, SKILL_DIRS.draft, id + ".md");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, skillMarkdown(skill), { flag: "wx" });
    return skill;
  }

  async setStatus(id: string, status: SkillStatus): Promise<Skill> {
    const s = await this.get(id);
    if (s.status === status) return s;
    const fromFile = path.join(this.root, SKILL_DIRS[s.status], id + ".md");
    const fromDir = path.join(this.root, SKILL_DIRS[s.status], id);
    const src = existsSync(fromFile) ? fromFile : fromDir;
    const dest = path.join(this.root, SKILL_DIRS[status], path.basename(src));
    await mkdir(path.dirname(dest), { recursive: true });
    if (existsSync(dest)) throw new ConflictError("Destino já existe: " + dest);
    await rename(src, dest);
    return { ...s, status };
  }
}

interface StateFile {
  projects: Record<string, { status: string; version: number; sessions: Session[]; updatedAt: string; repoPath?: string }>;
}

/**
 * Projects = notes in 02-Projetos/*.md + runtime state in .butler-office/state.json.
 * Every state write is file-locked and guarded by an optimistic version check.
 */
export class ProjectStore {
  readonly stateFile: string;
  constructor(private readonly brainDir: string) {
    this.stateFile = path.join(brainDir, ".butler-office", "state.json");
  }

  private async readState(): Promise<StateFile> {
    if (!existsSync(this.stateFile)) return { projects: {} };
    return JSON.parse(await readFile(this.stateFile, "utf8")) as StateFile;
  }

  async hasState(): Promise<boolean> {
    return existsSync(this.stateFile);
  }

  async list(): Promise<Project[]> {
    const dir = path.join(this.brainDir, "02-Projetos");
    const state = await this.readState();
    const notes = existsSync(dir) ? (await readdir(dir)).filter((n) => n.endsWith(".md")).sort() : [];
    const out: Project[] = [];
    for (const n of notes) {
      const id = n.replace(/\.md$/, "");
      const { meta, body } = parseFrontmatter(await readFile(path.join(dir, n), "utf8"));
      const st = state.projects[id];
      const heading = /^#\s+(.+)$/m.exec(body)?.[1];
      out.push({
        id,
        name: meta.name ?? heading ?? id,
        description: meta.description ?? "",
        repoPath: st?.repoPath ?? meta.repo,
        status: st?.status ?? "idle",
        version: st?.version ?? 0,
        sessions: st?.sessions ?? [],
        updatedAt: st?.updatedAt ?? "",
      });
    }
    return out;
  }

  async get(id: string): Promise<Project> {
    const p = (await this.list()).find((x) => x.id === id);
    if (!p) throw new NotFoundError("Projeto não encontrado: " + id);
    return p;
  }

  async create(input: { name: string; description?: string; repoPath?: string }): Promise<Project> {
    if (!input.name?.trim()) throw new ValidationError("name é obrigatório");
    const id = slugify(input.name);
    const file = path.join(this.brainDir, "02-Projetos", id + ".md");
    await mkdir(path.dirname(file), { recursive: true });
    const note = ["---", "name: " + JSON.stringify(input.name.trim()), "description: " + JSON.stringify(input.description ?? ""), ...(input.repoPath ? ["repo: " + JSON.stringify(input.repoPath)] : []), "---", "", "# " + input.name.trim(), "", input.description ?? "", ""].join("\n");
    try {
      await writeFile(file, note, { flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new ConflictError("Projeto já existe: " + id);
      throw err;
    }
    return this.get(id);
  }

  /**
   * Optimistic-lock update: fails with ConflictError when expectedVersion is
   * stale. The mutator receives the current project and returns the patch.
   */
  async update(
    id: string,
    expectedVersion: number,
    mutate: (p: Project) => Partial<Pick<Project, "status" | "sessions" | "repoPath">>,
  ): Promise<Project> {
    await this.get(id);
    return withFileLock(this.stateFile, async () => {
      const state = await this.readState();
      const cur = state.projects[id] ?? { status: "idle", version: 0, sessions: [], updatedAt: "" };
      if (cur.version !== expectedVersion) {
        throw new ConflictError("Versão desatualizada para " + id + ": esperada " + expectedVersion + ", atual " + cur.version);
      }
      const project = { ...(await this.get(id)), ...cur };
      const patch = mutate(project);
      const next = { ...cur, ...patch, version: cur.version + 1, updatedAt: new Date().toISOString() };
      state.projects[id] = next;
      await atomicWrite(this.stateFile, JSON.stringify(state, null, 2) + "\n");
      return { ...project, ...next };
    });
  }

  /** Retries an optimistic update a few times on conflicts (read-modify-write loop). */
  async mutate(id: string, mutate: (p: Project) => Partial<Pick<Project, "status" | "sessions" | "repoPath">>, retries = 8): Promise<Project> {
    for (let i = 0; ; i++) {
      const p = await this.get(id);
      try {
        return await this.update(id, p.version, mutate);
      } catch (err) {
        if (!(err instanceof ConflictError) || i >= retries) throw err;
      }
    }
  }
}

/** Append-only writes (session logs, learnings) — never rewrites existing content. */
export async function appendLine(file: string, line: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await withFileLock(file, async () => {
    await writeFile(file, line.endsWith("\n") ? line : line + "\n", { flag: "a" });
  });
}
