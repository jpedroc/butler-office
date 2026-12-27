import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { commandExists, type ConnectorRegistry } from "../connectors/index.js";
import type { Agent, Skill } from "../shared/types.js";
import { OfficeBus } from "../server/bus.js";
import { ConflictError, slugify } from "../server/store.js";
import { initBrain } from "./initBrain.js";

const exec = promisify(execFile);

export interface DiscoveredRunner {
  id: string;
  name: string;
  cliCommand: string;
  installed: boolean;
}

export interface RepoCommit {
  hash: string;
  date: string;
  subject: string;
}

export interface DiscoveredRepo {
  id: string;
  name: string;
  path: string;
  stack: string[];
  branch: string;
  commits: RepoCommit[];
  dirtyFiles: number;
  hasNote: boolean;
}

export interface BrainScan {
  notes: number;
  sessionLogs: number;
  learnings: number;
  skills: number;
}

export interface DiscoverResult {
  brainDir: string;
  projectsDir: string;
  runners: DiscoveredRunner[];
  repos: DiscoveredRepo[];
  brain: BrainScan;
}

export interface BootstrapResult extends DiscoverResult {
  harness: string | null;
  mode: "ai" | "heuristic";
  summary: string;
  notes: { created: string[]; skipped: string[] };
  draftSkills: Skill[];
  recommendedAgents: Agent[];
}

export interface DiscoverOptions {
  brainDir: string;
  projectsDir: string;
  registry: ConnectorRegistry;
  /** Harness used for the AI summary (default: first installed). */
  harness?: string;
  /** false = never call a CLI, use heuristics only (tests / offline). */
  ai?: boolean;
  /** Max time for the AI call before falling back to heuristics. */
  aiTimeoutMs?: number;
}

const SKIP = new Set(["node_modules", "dist", "build", "target", "out", "vendor", ".venv", "venv"]);

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec("git", ["-C", cwd, ...args], { timeout: 10000, maxBuffer: 1024 * 1024 });
    return stdout.trim();
  } catch {
    return "";
  }
}

/** Detects the stack from well-known manifest files. */
export async function detectStack(dir: string): Promise<string[]> {
  const has = (f: string) => existsSync(path.join(dir, f));
  const stack: string[] = [];
  if (has("package.json")) {
    stack.push("Node");
    try {
      const pkg = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps.typescript) stack.push("TypeScript");
      if (deps.next) stack.push("Next.js");
      else if (deps.react) stack.push("React");
      if (deps.express) stack.push("Express");
      if (deps.vue) stack.push("Vue");
    } catch {
      /* invalid package.json: keep "Node" */
    }
  }
  if (has("pom.xml")) stack.push("Java (Maven)");
  if (has("build.gradle") || has("build.gradle.kts")) stack.push("Java/Kotlin (Gradle)");
  if (has("pubspec.yaml")) stack.push("Flutter");
  if (has("pyproject.toml") || has("requirements.txt")) stack.push("Python");
  if (has("go.mod")) stack.push("Go");
  if (has("Cargo.toml")) stack.push("Rust");
  if (has("Gemfile")) stack.push("Ruby");
  if (has("composer.json")) stack.push("PHP");
  try {
    if ((await readdir(dir)).some((f) => f.endsWith(".csproj") || f.endsWith(".sln"))) stack.push(".NET");
  } catch {
    /* unreadable */
  }
  return stack.length ? stack : ["Desconhecida"];
}

async function scanRepo(dir: string, brainDir: string): Promise<DiscoveredRepo> {
  const name = path.basename(dir);
  const id = slugify(name);
  const log = await git(dir, ["log", "-n", "5", "--date=short", "--pretty=format:%h%x09%ad%x09%s"]);
  const commits = log
    ? log.split("\n").map((l) => {
        const [hash = "", date = "", ...rest] = l.split("\t");
        return { hash, date, subject: rest.join("\t") };
      })
    : [];
  const status = await git(dir, ["status", "--porcelain"]);
  return {
    id,
    name,
    path: dir,
    stack: await detectStack(dir),
    branch: (await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])) || "(sem commits)",
    commits,
    dirtyFiles: status ? status.split("\n").length : 0,
    hasNote: existsSync(path.join(brainDir, "02-Projetos", id + ".md")),
  };
}

async function countFiles(dir: string, ext: string): Promise<number> {
  if (!existsSync(dir)) return 0;
  return (await readdir(dir)).filter((f) => f.endsWith(ext)).length;
}

/** Step 1 + 2: runners on this machine, git repos in projectsDir, what the brain already has. */
export async function discover(opts: DiscoverOptions): Promise<DiscoverResult> {
  const brainDir = path.resolve(opts.brainDir);
  const projectsDir = path.resolve(opts.projectsDir);
  if (!existsSync(projectsDir) || !(await stat(projectsDir)).isDirectory()) throw new Error("Pasta de projetos não encontrada: " + projectsDir);

  const runners = await Promise.all(
    opts.registry.list().map(async (c) => ({ id: c.id, name: c.name, cliCommand: c.cliCommand, installed: await commandExists(c.cliCommand) })),
  );

  const candidates: string[] = [];
  if (existsSync(path.join(projectsDir, ".git"))) candidates.push(projectsDir);
  for (const entry of await readdir(projectsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || SKIP.has(entry.name)) continue;
    const full = path.join(projectsDir, entry.name);
    if (existsSync(path.join(full, ".git"))) candidates.push(full);
  }
  const repos = await Promise.all(candidates.slice(0, 50).map((d) => scanRepo(d, brainDir)));
  repos.sort((a, b) => (b.commits[0]?.date ?? "").localeCompare(a.commits[0]?.date ?? ""));

  let learnings = 0;
  const apr = path.join(brainDir, "04-Reflexoes", "APRENDIZADOS.md");
  if (existsSync(apr)) learnings = (await readFile(apr, "utf8")).split("\n").filter((l) => l.startsWith("- ")).length;
  const skillsRoot = path.join(brainDir, "06-Setup", "skills");
  let skills = 0;
  for (const s of ["active", "drafts", "archived"]) skills += existsSync(path.join(skillsRoot, s)) ? (await readdir(path.join(skillsRoot, s))).length : 0;

  return {
    brainDir,
    projectsDir,
    runners,
    repos,
    brain: {
      notes: await countFiles(path.join(brainDir, "02-Projetos"), ".md"),
      sessionLogs: await countFiles(path.join(brainDir, ".butler-office", "sessions"), ".log"),
      learnings,
      skills,
    },
  };
}

interface AiPlan {
  summary?: string;
  ondeParou?: Record<string, string>;
  skills?: { name: string; description?: string }[];
}

/** Heuristic plan used when no harness CLI is available (or the AI answer is unusable). */
export function heuristicPlan(d: DiscoverResult): Required<AiPlan> {
  const installed = d.runners.filter((r) => r.installed).map((r) => r.name);
  const latest = d.repos.find((r) => r.commits.length);
  const summary = [
    d.repos.length + " repositório(s) em " + path.basename(d.projectsDir) + "; runners instalados: " + (installed.join(", ") || "nenhum (modo simulação)") + ".",
    latest ? "Atividade mais recente: " + latest.name + " (" + latest.commits[0]!.date + ") — " + latest.commits[0]!.subject + "." : "Nenhum commit encontrado.",
    "Segundo cérebro: " + d.brain.notes + " nota(s) de projeto, " + d.brain.sessionLogs + " log(s) de sessão, " + d.brain.learnings + " aprendizado(s).",
  ].join(" ");
  const ondeParou: Record<string, string> = {};
  for (const r of d.repos) {
    const c = r.commits[0];
    ondeParou[r.id] = c
      ? "Branch " + r.branch + ". Último commit em " + c.date + ": \"" + c.subject + "\"" + (r.dirtyFiles ? " — " + r.dirtyFiles + " arquivo(s) com mudanças não commitadas." : ".")
      : "Repositório sem commits ainda.";
  }
  const stacks = new Set(d.repos.flatMap((r) => r.stack));
  const skills: { name: string; description: string }[] = [];
  if (stacks.has("Node")) skills.push({ name: "Rodar testes Node", description: "Antes de abrir PR em projeto Node: npm ci && npm test." });
  if ([...stacks].some((s) => s.startsWith("Java"))) skills.push({ name: "Build Java", description: "Rodar ./mvnw verify ou ./gradlew build antes do PR." });
  if (stacks.has("Flutter")) skills.push({ name: "Rodar app Flutter no emulador", description: "flutter test + smoke no emulador via Nitro (mobile_emulator)." });
  if (stacks.has("Python")) skills.push({ name: "Rodar pytest", description: "Criar venv, instalar dependências e rodar pytest." });
  if (d.repos.length) skills.push({ name: "Retomar projeto pelo Onde parou", description: "Ler 02-Projetos/<repo>.md, conferir branch e últimos commits antes de continuar." });
  return { summary, ondeParou, skills };
}

function parseAiPlan(text: string): AiPlan | null {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return null;
  try {
    const plan = JSON.parse(m[0]) as AiPlan;
    return typeof plan === "object" && plan ? plan : null;
  } catch {
    return null;
  }
}

function recommendedAgents(d: DiscoverResult): Agent[] {
  const stacks = new Set(d.repos.flatMap((r) => r.stack));
  const out: Agent[] = [];
  if ([...stacks].some((s) => ["React", "Next.js", "Vue"].includes(s)))
    out.push({ id: "pixel-frontend", name: "Pixel Frontend", role: "Frontend", harness: "cursor", capabilities: ["frontend", "code_edit"], description: "Recomendado pelo Setup Inteligente (projetos web detectados).", enabled: false });
  if (stacks.has("Flutter"))
    out.push({ id: "volt-mobile", name: "Volt Mobile/Emulator", role: "Mobile & Emulador", harness: "nitro", capabilities: ["mobile_emulator", "internal_integrations"], description: "Recomendado pelo Setup Inteligente (Flutter detectado).", enabled: false });
  if ([...stacks].some((s) => ["Node", "Python", "Go", "Java (Maven)", "Java/Kotlin (Gradle)"].includes(s)))
    out.push({ id: "forge-backend", name: "Forge Backend", role: "Backend & APIs", harness: "codex", capabilities: ["api_backend", "code_edit", "tests"], description: "Recomendado pelo Setup Inteligente (backend detectado).", enabled: false });
  out.push({ id: "sentinela-review", name: "Sentinela Review", role: "Revisão de código", harness: "claude", capabilities: ["code_review"], description: "Recomendado pelo Setup Inteligente: revisão antes de merge.", enabled: false });
  return out;
}

const noteFor = (r: DiscoveredRepo, ondeParou: string) =>
  [
    "---",
    "name: " + JSON.stringify(r.name),
    "description: " + JSON.stringify("Stack: " + r.stack.join(", ")),
    "repo: " + JSON.stringify(r.path),
    "---",
    "",
    "# " + r.name,
    "",
    "## Onde parou",
    "",
    ondeParou,
    "",
    "## Commits recentes",
    "",
    ...(r.commits.length ? r.commits.map((c) => "- " + c.date + " " + c.hash + " — " + c.subject) : ["- (nenhum)"]),
    "",
    "## Stack",
    "",
    "- " + r.stack.join("\n- "),
    "",
    "## Próximos passos",
    "",
    "- (preencher)",
    "",
    "> Pré-preenchido pelo Setup Inteligente do Butler Office. Edite à vontade: o setup nunca sobrescreve esta nota.",
    "",
  ].join("\n");

/**
 * Step 3: AI-assisted bootstrap. Uses the chosen harness CLI when installed
 * (or heuristics otherwise) to summarise recent work, pre-fill MISSING project
 * notes and propose draft skills + recommended (disabled) agents.
 * Never overwrites existing notes, skills or agents.
 */
export async function discoverAndBootstrap(opts: DiscoverOptions): Promise<BootstrapResult> {
  await initBrain(opts.brainDir);
  const d = await discover(opts);
  const bus = new OfficeBus(d.brainDir, opts.registry);

  const installed = d.runners.filter((r) => r.installed && opts.registry.isEnabled(r.id));
  const harness = opts.harness ?? installed.find((r) => ["claude", "codex", "cursor", "copilot", "nitro"].includes(r.id))?.id ?? null;
  const heuristic = heuristicPlan(d);
  let plan: Required<AiPlan> = heuristic;
  let mode: "ai" | "heuristic" = "heuristic";

  const canUseAi = opts.ai !== false && process.env.BUTLER_SIMULATE !== "1" && harness && installed.some((r) => r.id === harness);
  if (canUseAi) {
    const connector = opts.registry.get(harness!)!;
    const prompt = [
      "Você é o Mordomo de um escritório de agentes. Com base nos dados abaixo, responda APENAS um JSON",
      '{"summary": string, "ondeParou": {"<repoId>": string}, "skills": [{"name": string, "description": string}]}',
      "em português, curto. Não invente dados pessoais nem segredos.",
      JSON.stringify({ repos: d.repos.map((r) => ({ id: r.id, stack: r.stack, branch: r.branch, commits: r.commits, dirtyFiles: r.dirtyFiles })), brain: d.brain }),
    ].join("\n");
    try {
      const result = await Promise.race([
        connector.runTask({ taskId: "setup", projectId: "setup", prompt, capabilities: [], cwd: d.brainDir }),
        new Promise<null>((r) => setTimeout(() => r(null), opts.aiTimeoutMs ?? 120000)),
      ]);
      const ai = result && result.ok && result.mode === "cli" ? parseAiPlan(result.log.join("\n")) : null;
      if (ai) {
        plan = {
          summary: ai.summary || heuristic.summary,
          ondeParou: { ...heuristic.ondeParou, ...(ai.ondeParou ?? {}) },
          skills: ai.skills?.length ? ai.skills.slice(0, 8) : heuristic.skills,
        };
        mode = "ai";
      }
    } catch {
      /* fall back to heuristics */
    }
  }

  // Never overwrite: "wx" flag skips existing notes.
  const notes = { created: [] as string[], skipped: [] as string[] };
  await mkdir(path.join(d.brainDir, "02-Projetos"), { recursive: true });
  for (const r of d.repos) {
    const rel = "02-Projetos/" + r.id + ".md";
    try {
      await writeFile(path.join(d.brainDir, rel), noteFor(r, plan.ondeParou[r.id] ?? heuristic.ondeParou[r.id] ?? ""), { flag: "wx" });
      notes.created.push(rel);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") notes.skipped.push(rel);
      else throw err;
    }
  }

  const draftSkills: Skill[] = [];
  for (const s of plan.skills) {
    try {
      draftSkills.push(await bus.createSkill({ name: s.name, description: s.description ?? "", body: "- " + (s.description ?? s.name) + "\n", source: "setup-inteligente" }));
    } catch (err) {
      if (!(err instanceof ConflictError)) throw err;
    }
  }

  const agents: Agent[] = [];
  const existing = new Set((await bus.agents.list()).map((a) => a.id));
  for (const a of recommendedAgents(d)) {
    if (existing.has(a.id) || !opts.registry.get(a.harness)) continue;
    agents.push(await bus.agents.create(a));
  }

  const report = path.join(d.brainDir, ".butler-office", "setup", "ultimo-setup.md");
  await mkdir(path.dirname(report), { recursive: true });
  await writeFile(
    report,
    ["# Setup Inteligente", "", "Modo: " + mode + (harness ? " (" + harness + ")" : ""), "", plan.summary, "", "## Notas criadas", ...notes.created.map((n) => "- " + n), "", "## Skills em rascunho", ...draftSkills.map((s) => "- " + s.name), ""].join("\n"),
  );

  return { ...d, harness, mode, summary: plan.summary, notes, draftSkills, recommendedAgents: agents };
}
