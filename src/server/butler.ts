import { spawn } from "node:child_process";
import { HERMES_BUTLER_WORKSPACE, runNoShell } from "../connectors/hermes.js";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type {
  ButlerChatReply,
  ButlerFact,
  ButlerRecommendation,
  ButlerStatus,
  DiscoveredSession,
  OpenedNote,
  PersonaStatus,
  WorkfrontBoard,
} from "../shared/types.js";
import { withFileLock } from "./lock.js";
import { isInside } from "./security.js";
import { ValidationError } from "./store.js";

/**
 * The conversational Butler.
 *
 * - Persona comes from ONE external file (butler.personaFile, e.g. the user's
 *   ROTOM.md), read-only. Nothing is copied into the repo; when it is missing
 *   the status says so and nothing pretends the persona was replicated.
 * - POST /api/butler/chat is CONVERSATION ONLY: it answers from observed facts
 *   (discovered sessions, Frentes and notes the user explicitly opened) and
 *   never delegates, resumes or touches a repo. Actions live on their own
 *   endpoints and UI controls.
 * - History is persisted in <dataDir>/butler-chat.json, independent of any harness.
 */

export interface ButlerHarnessAdapter {
  id: string;
  /** Must not edit files. Receives persona + facts + question, returns text. */
  ask(input: { persona?: string; facts: ButlerFact[]; question: string }): Promise<string>;
}

export interface ButlerOptions {
  dataDir: string;
  personaFile?: string;
  /** Extra roots the persona symlink may resolve into (e.g. brainDir). */
  personaRoots?: string[];
  harness?: string;
  allowHarnessCall?: boolean;
  /** Test/advanced injection; otherwise a read-only CLI adapter is built when allowed. */
  adapter?: ButlerHarnessAdapter;
  /** CLI settings of the fixed harness (harnesses.<id>: cliCommand, timeoutMs, toolsets). */
  harnessCli?: HarnessCliOptions;
  board: () => Promise<WorkfrontBoard>;
}

interface HistoryEntry {
  role: "user" | "butler";
  text: string;
  at: string;
  facts?: ButlerFact[];
  recommendation?: ButlerRecommendation | null;
}

const MAX_PERSONA_BYTES = 256 * 1024;
const MAX_HISTORY = 200;
const expand = (p: string) => (p.startsWith("~") ? path.join(homedir(), p.slice(1)) : p);

/** Reads and validates the external persona file (never writes). */
export function readPersona(personaFile: string | undefined, roots: string[] = []): { status: PersonaStatus; content?: string } {
  if (!personaFile?.trim()) return { status: { loaded: false, reason: "butler.personaFile não configurado — contrato de persona não carregado (nenhuma persona é simulada)" } };
  const abs = path.resolve(expand(personaFile.trim()));
  const shown = abs;
  if (!existsSync(abs)) return { status: { loaded: false, reason: "personaFile não encontrado", sourcePath: shown } };
  try {
    const realFile = realpathSync(abs);
    if (lstatSync(abs).isSymbolicLink()) {
      const allowed = [realpathSync(path.dirname(abs)), ...roots.filter((r) => existsSync(r)).map((r) => realpathSync(r))];
      if (!allowed.some((r) => isInside(r, realFile))) return { status: { loaded: false, reason: "personaFile é um symlink para fora da pasta permitida", sourcePath: shown } };
    }
    const st = statSync(realFile);
    if (!st.isFile()) return { status: { loaded: false, reason: "personaFile não é um arquivo", sourcePath: shown } };
    if (!/\.(md|markdown|txt)$/i.test(realFile)) return { status: { loaded: false, reason: "personaFile deve ser .md/.txt", sourcePath: shown } };
    if (st.size > MAX_PERSONA_BYTES) return { status: { loaded: false, reason: "personaFile grande demais", sourcePath: shown } };
    const content = readFileSync(realFile, "utf8");
    const title = /^#\s+(.+)$/m.exec(content)?.[1]?.trim();
    return {
      status: { loaded: true, sourcePath: shown, sha256Short: createHash("sha256").update(content).digest("hex").slice(0, 12), bytes: st.size, ...(title ? { title } : {}) },
      content,
    };
  } catch (e) {
    return { status: { loaded: false, reason: "personaFile ilegível: " + (e as Error).message, sourcePath: shown } };
  }
}

/** Minimal Butler duties appended to the user's own persona contract. */
export const BUTLER_DUTIES = [
  "Você é o Mordomo do Butler Office: orquestra sessões de vários harnesses.",
  "Em conversa você só lê fatos observados; nunca delega, retoma ou altera repositórios.",
  "Separe sempre Fatos observados de Inferência/Recomendação.",
].join("\n");

const RESUME_Q = /(onde\s+paramos|retom|continuar|continua|parei|última\s+sess|qual\s+sess)/i;

export class ButlerService {
  private readonly file: string;
  private readonly opened = new Map<string, OpenedNote>();
  private readonly adapter?: ButlerHarnessAdapter;

  constructor(private readonly opts: ButlerOptions) {
    this.file = path.join(opts.dataDir, "butler-chat.json");
    if (opts.allowHarnessCall && opts.harness) this.adapter = opts.adapter ?? readOnlyCliAdapter(opts.harness, opts.dataDir, opts.harnessCli);
  }

  persona() {
    return readPersona(this.opts.personaFile, this.opts.personaRoots);
  }

  /** Called ONLY when the user explicitly opens a note in the read-only viewer. */
  noteOpened(note: { path: string; title: string }): void {
    this.opened.set(note.path, { path: note.path, title: note.title, openedAt: new Date().toISOString() });
  }

  openedNotes(): OpenedNote[] {
    return [...this.opened.values()].sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  }

  async history(): Promise<HistoryEntry[]> {
    if (!existsSync(this.file)) return [];
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8")) as { messages?: HistoryEntry[] };
      return Array.isArray(raw.messages) ? raw.messages : [];
    } catch {
      return [];
    }
  }

  async status(): Promise<ButlerStatus> {
    return {
      persona: this.persona().status,
      harness: { id: this.opts.harness ?? null, allowHarnessCall: !!this.opts.allowHarnessCall },
      mode: "conversation",
      readOnly: true,
      history: (await this.history()).length,
      openedNotes: this.openedNotes(),
    };
  }

  /** Conversation mode: read-only answer from observed facts. executed is always []. */
  async chat(message: string): Promise<ButlerChatReply> {
    const question = (message ?? "").trim();
    if (!question) throw new ValidationError("message é obrigatório");
    if (question.length > 4000) throw new ValidationError("mensagem longa demais");
    const persona = this.persona();
    const board = await this.opts.board();
    const facts = collectFacts(board, this.openedNotes());
    const wantsResume = RESUME_Q.test(question);
    const recommendation = wantsResume ? recommend(board) : null;
    const text = compose(wantsResume, facts, recommendation, persona.status);
    const harness: ButlerChatReply["harness"] = { id: this.opts.harness ?? null, called: false };
    if (!this.opts.harness) harness.reason = "sem harness fixo: resposta montada só com fatos observados";
    else if (!this.opts.allowHarnessCall) harness.reason = "chamada ao harness desligada (butler.allowHarnessCall: false)";
    else if (!this.adapter) harness.reason = "harness sem modo somente-leitura conhecido";
    else {
      try {
        harness.reply = await this.adapter.ask({ persona: persona.content ? persona.content + "\n\n" + BUTLER_DUTIES : BUTLER_DUTIES, facts, question });
        harness.called = true;
      } catch (e) {
        harness.reason = "falha no harness: " + (e as Error).message;
      }
    }
    const reply: ButlerChatReply = { mode: "conversation", readOnly: true, question, text, facts, recommendation, executed: [], persona: persona.status, harness, at: new Date().toISOString() };
    await this.append([
      { role: "user", text: question, at: reply.at },
      { role: "butler", text: harness.reply ? harness.reply : text, at: reply.at, facts, recommendation },
    ]);
    return reply;
  }

  private async append(entries: HistoryEntry[]): Promise<void> {
    await withFileLock(this.file, async () => {
      const all = [...(await this.history()), ...entries].slice(-MAX_HISTORY);
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = this.file + "." + process.pid + "." + Date.now() + ".tmp";
      await writeFile(tmp, JSON.stringify({ messages: all }, null, 2) + "\n");
      await rename(tmp, this.file);
    });
  }
}

/* ------------------------------ facts & answer ------------------------------ */

const when = (iso?: string) => iso ?? "desconhecido";

function sessionFact(s: DiscoveredSession, workfront?: string): ButlerFact {
  return {
    kind: "session",
    label:
      s.harness + " · " + s.id.slice(0, 12) + " · " + (s.origin === "existing" ? "existente" : "criada pelo Butler") +
      (s.repoName ? " · repo " + s.repoName : "") + (s.branch ? " · branch " + s.branch : "") +
      (s.origin === "existing" ? " · última atividade observada " + when(s.lastActivityAt) : " · " + s.activityLabel),
    sessionKey: s.key,
    sessionId: s.id,
    harness: s.harness,
    origin: s.origin,
    ...(s.repoName ? { repo: s.repoName } : {}),
    ...(s.branch ? { branch: s.branch } : {}),
    ...(workfront ? { workfront } : {}),
    ...(s.lastActivityAt ? { lastObservedAt: s.lastActivityAt } : {}),
  };
}

export function collectFacts(board: WorkfrontBoard, notes: OpenedNote[]): ButlerFact[] {
  const facts: ButlerFact[] = [];
  for (const f of board.fronts) {
    const repos = f.workfront.repos.map((r) => r.label).join(", ") || "sem repos";
    facts.push({ kind: "workfront", label: "Frente " + f.workfront.name + " · " + f.sessions.length + " sessão(ões) · repos: " + repos, workfront: f.workfront.name });
    for (const s of f.sessions.slice(0, 6)) facts.push(sessionFact(s, f.workfront.name));
  }
  if (board.unlinked.length) {
    facts.push({ kind: "gap", label: board.unlinked.length + " sessão(ões) em Sem vínculo (repo ambíguo ou fora das frentes)" });
    for (const s of board.unlinked.slice(0, 4)) facts.push({ ...sessionFact(s), label: sessionFact(s).label + " · motivo: " + s.reason });
  }
  for (const n of notes.slice(0, 5)) facts.push({ kind: "note", label: "Nota aberta por você: " + n.path });
  if (!facts.length) facts.push({ kind: "gap", label: "Nenhuma sessão descoberta e nenhuma frente cadastrada" });
  return facts;
}

/** Most recent observed session inside a Frente; ambiguous ones are never picked automatically. */
export function recommend(board: WorkfrontBoard): ButlerRecommendation | null {
  const candidates = board.fronts.flatMap((f) => f.sessions.map((s) => ({ s, front: f.workfront.name })));
  candidates.sort((a, b) => (b.s.lastActivityAt ?? "").localeCompare(a.s.lastActivityAt ?? ""));
  const top = candidates[0];
  if (!top) return null;
  const second = candidates[1];
  const sameFront = candidates.filter((c) => c.front === top.front).length;
  const reasons = [
    "é a atividade observada mais recente (" + when(top.s.lastActivityAt) + ")",
    "está na frente " + top.front + (top.s.repoName ? ", repo " + top.s.repoName : "") + (top.s.branch ? ", branch " + top.s.branch : ""),
  ];
  if (sameFront > 1) reasons.push(sameFront + " sessões nessa frente — as outras ficam como contexto");
  if (board.unlinked.length) reasons.push(board.unlinked.length + " sessão(ões) sem vínculo ficaram de fora por ambiguidade");
  const gapMs = second?.s.lastActivityAt && top.s.lastActivityAt ? Date.parse(top.s.lastActivityAt) - Date.parse(second.s.lastActivityAt) : Infinity;
  return {
    sessionKey: top.s.key,
    sessionId: top.s.id,
    harness: top.s.harness,
    workfront: top.front,
    reason: reasons.join("; "),
    ...(top.s.resumeCommand ? { resumeCommand: top.s.resumeCommand } : {}),
    confidence: !top.s.lastActivityAt ? "baixa" : gapMs > 60 * 60 * 1000 ? "alta" : "média",
  };
}

function compose(wantsResume: boolean, facts: ButlerFact[], rec: ButlerRecommendation | null, persona: PersonaStatus): string {
  const lines: string[] = [];
  lines.push("Fatos observados:");
  for (const f of facts.slice(0, 12)) lines.push("• " + f.label);
  lines.push("");
  lines.push("Inferência / Recomendação:");
  if (rec) {
    lines.push("→ Retome " + rec.harness + " " + rec.sessionId + (rec.workfront ? " (frente " + rec.workfront + ")" : "") + " — " + rec.reason + ". Confiança " + rec.confidence + ".");
    if (rec.resumeCommand) lines.push("Para retomar você mesmo: " + rec.resumeCommand + " (não executei nada).");
  } else if (!wantsResume) {
    lines.push("→ Sem recomendação para esta pergunta. Para agir (delegar, retomar, criar hook/gate) use os controles de ação — a conversa não executa nada.");
  } else {
    lines.push("→ Não há sessão vinculada a uma frente para recomendar. Crie uma frente ou vincule uma sessão de Sem vínculo.");
  }
  if (!persona.loaded) lines.push("", "Obs.: contrato de persona não configurado — respondo no modo neutro.");
  return lines.join("\n");
}

/* --------------------- optional read-only harness adapter --------------------- */

export interface HarnessCliOptions {
  cliCommand?: string;
  timeoutMs?: number;
  /** Hermes only: toolsets allowed in conversation (default "session_search", read-only). */
  toolsets?: string;
  /** Hermes only: per-invocation provider/model (--provider / -m), e.g. nvidia + nvidia/nemotron-3-super-120b-a12b. */
  provider?: string;
  model?: string;
}

/** Windows caps a command line at ~32k chars; keep the one-shot prompt well below it. */
export const MAX_ARGV_PROMPT = 24_000;
export const HERMES_BUTLER_TOOLSETS = "session_search";
export const HERMES_BUTLER_TIMEOUT_MS = 90_000;

/** Current local date/time, so questions like "qual a data de hoje?" are answered from the clock, not guessed. */
export function butlerNowLine(now = new Date()): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
  const local = now.toLocaleString("pt-BR", { dateStyle: "full", timeStyle: "short" });
  return "Agora (relógio desta máquina): " + local + " · fuso " + tz + " · ISO " + now.toISOString() + ".";
}

export function buildButlerPrompt(input: { persona?: string; facts: ButlerFact[]; question: string; now?: Date }, max = Infinity): string {
  const tail = "\n\n" + butlerNowLine(input.now) + "\n\nFatos observados:\n" + input.facts.map((f) => "- " + f.label).join("\n") + "\n\nPergunta: " + input.question + "\nResponda em português, de forma direta: comece pela resposta à pergunta (use o relógio acima quando a pergunta for sobre data/hora) e depois, se útil, separe Fatos observados de Recomendação. Modo conversa somente leitura: não execute comandos, não edite arquivos e não retome sessões.";
  let persona = input.persona ?? "";
  if (persona.length + tail.length > max) persona = persona.slice(0, Math.max(0, max - tail.length - 40)) + "\n[persona truncada]";
  const full = (persona ? persona : "") + tail;
  return full.length > max ? full.slice(0, max) : full;
}

/**
 * Hermes argv for the Butler: one-shot (-z prints only the final answer), --ignore-rules
 * (no AGENTS.md/memory/skills auto-injection) and a read-only toolset (-t).
 */
export function hermesButlerArgs(prompt: string, toolsets = HERMES_BUTLER_TOOLSETS, override: { provider?: string; model?: string } = {}): string[] {
  const t = toolsets && /^[A-Za-z0-9_,:-]+$/.test(toolsets) ? toolsets : HERMES_BUTLER_TOOLSETS;
  const args = ["-z", prompt, "--ignore-rules", "-t", t, "--reasoning", "none"];
  if (override.provider && /^[A-Za-z0-9._-]{1,40}$/.test(override.provider)) {
    args.push("--ignore-user-config", "--provider", override.provider);
  }
  if (override.model && /^[A-Za-z0-9._:/@-]{1,120}$/.test(override.model)) args.push("-m", override.model);
  return args;
}

/**
 * Only harnesses with a non-editing mode are allowed:
 * - Claude Code: "-p" (print) with "--permission-mode plan" (no edits).
 * - Hermes (v0.22.5+): "-z" one-shot + "--ignore-rules" + read-only toolset, no shell, timeout.
 * Others: not supported.
 */
export function readOnlyCliAdapter(harness: string, cwd: string, cli: HarnessCliOptions = {}): ButlerHarnessAdapter | undefined {
  if (harness === "hermes") {
    const bin = cli.cliCommand || "hermes";
    const timeoutMs = cli.timeoutMs ?? HERMES_BUTLER_TIMEOUT_MS;
    return {
      id: "hermes",
      ask: async (input) => {
        if (path.isAbsolute(bin) && !existsSync(bin)) throw new Error("hermes não encontrado em " + bin);
        // Dedicated workspace: keeps Butler chats out of discovery and away from repo AGENTS.md files.
        const workdir = path.join(cwd, HERMES_BUTLER_WORKSPACE);
        await mkdir(workdir, { recursive: true });
        let out: string;
        try {
          out = await runNoShell(bin, hermesButlerArgs(buildButlerPrompt(input, MAX_ARGV_PROMPT), cli.toolsets, { provider: cli.provider, model: cli.model }), { timeoutMs, cwd: workdir });
        } catch (e) {
          if ((e as { code?: string }).code === "ENOENT") throw new Error("hermes não instalado/encontrado no PATH (configure harnesses.hermes.cliCommand)");
          throw new Error("hermes: " + (e as Error).message);
        }
        const text = out.replace(/\u001b\[[0-9;]*m/g, "").trim();
        if (!text) throw new Error("hermes respondeu vazio");
        return text;
      },
    };
  }
  if (harness !== "claude") return undefined;
  return {
    id: "claude",
    ask: ({ persona, facts, question }) =>
      new Promise((resolve, reject) => {
        const prompt = buildButlerPrompt({ persona, facts, question });
        const child = spawn(cli.cliCommand || "claude", ["-p", "--permission-mode", "plan"], { cwd, stdio: ["pipe", "pipe", "pipe"] });
        let out = "";
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error("timeout"));
        }, cli.timeoutMs ?? 60_000);
        child.stdout.on("data", (d: Buffer) => (out += d.toString()));
        child.on("error", (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.on("exit", (code) => {
          clearTimeout(timer);
          if (code === 0) resolve(out.trim());
          else reject(new Error("claude saiu com código " + code));
        });
        child.stdin.end(prompt);
      }),
  };
}
