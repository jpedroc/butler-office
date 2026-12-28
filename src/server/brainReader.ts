import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { BrainNote, BrainNoteRef, BrainSection, BrainTree } from "../shared/types.js";
import { isInside, PathDeniedError, resolveInsideRoot } from "./security.js";

/**
 * On-demand, READ-ONLY reader for the user's second brain (brainDir).
 *
 * - Only read APIs (readdir/lstat/stat/realpath/readFile): nothing is created,
 *   copied, touched or initialized inside brainDir.
 * - Detects the existing layout (00-Indice, 02-Projeto(s), 04-Reflexoes, 06-Setup…)
 *   without turning notes into projects.
 * - Symlinks are followed only when their real path stays inside brainDir.
 */
const NOTE_EXT = /\.(md|markdown|txt)$/i;
const SKIP_DIRS = new Set([".git", ".obsidian", ".trash", "node_modules", ".butler-office", ".butler-data"]);
const MAX_NOTE_BYTES = 512 * 1024;

const SECTION_RULES: Array<{ re: RegExp; kind: BrainSection["kind"] }> = [
  { re: /^0*0[-_ .]*(indice|índice|index)/i, kind: "index" },
  { re: /^0*2[-_ .]*(projetos?|projects?)$/i, kind: "projects" },
  { re: /^0*4[-_ .]*(reflex(o|õ)es|reflections?)/i, kind: "reflections" },
  { re: /^0*6[-_ .]*setup/i, kind: "setup" },
];

export const sectionKind = (name: string): BrainSection["kind"] => SECTION_RULES.find((r) => r.re.test(name))?.kind ?? "other";

const titleOf = (file: string) => path.basename(file).replace(NOTE_EXT, "");

export class BrainReader {
  private readonly realRoot: string | null;
  readonly reason?: string;

  constructor(readonly root: string | null, private readonly opts: { maxDepth?: number; maxNotes?: number } = {}) {
    let real: string | null = null;
    let reason: string | undefined;
    if (!root) reason = "brainDir não configurado";
    else {
      try {
        real = realpathSync(root);
        if (!statSync(real).isDirectory()) {
          real = null;
          reason = "brainDir não é uma pasta";
        }
      } catch {
        reason = "brainDir não encontrado";
      }
    }
    this.realRoot = real;
    this.reason = reason;
  }

  get configured(): boolean {
    return this.realRoot !== null;
  }

  /** Lists notes grouped by the detected top-level folders. */
  tree(): BrainTree {
    if (!this.realRoot) return { configured: false, readOnly: true, sections: [], rootNotes: [], totalNotes: 0, truncated: false, blockedSymlinks: 0, reason: this.reason };
    const maxNotes = this.opts.maxNotes ?? 2000;
    const state = { count: 0, truncated: false, blocked: 0 };
    const sections: BrainSection[] = [];
    const rootNotes: BrainNoteRef[] = [];
    for (const entry of this.entries(this.realRoot, state)) {
      if (entry.dir) {
        const kind = sectionKind(entry.name);
        const notes: BrainNoteRef[] = [];
        this.walk(entry.real, entry.name, 1, notes, state, maxNotes);
        sections.push({ key: entry.name, label: entry.name, dir: entry.name, kind, notes });
      } else if (NOTE_EXT.test(entry.name) && state.count < maxNotes) {
        rootNotes.push(this.ref(entry.name, entry.real));
        state.count++;
      }
    }
    const order: Record<BrainSection["kind"], number> = { index: 0, projects: 1, reflections: 2, setup: 3, other: 4 };
    sections.sort((a, b) => order[a.kind] - order[b.kind] || a.label.localeCompare(b.label));
    return { configured: true, root: path.basename(this.realRoot), readOnly: true, sections, rootNotes, totalNotes: state.count, truncated: state.truncated, blockedSymlinks: state.blocked };
  }

  /** Opens one note (relative path) read-only. Throws PathDeniedError (400/403/404). */
  note(rel: string): BrainNote {
    if (!this.realRoot) throw new PathDeniedError(this.reason ?? "brainDir não configurado", 404);
    const real = resolveInsideRoot(this.realRoot, rel);
    const st = statSync(real);
    if (!st.isFile()) throw new PathDeniedError("não é uma nota", 400);
    if (!NOTE_EXT.test(real)) throw new PathDeniedError("só notas .md/.markdown/.txt", 400);
    if (st.size > MAX_NOTE_BYTES) throw new PathDeniedError("nota grande demais para o visualizador (" + st.size + " bytes)", 400);
    const content = readFileSync(real, "utf8");
    const relClean = rel.replace(/\\/g, "/").replace(/^\.\//, "");
    return { path: relClean, title: titleOf(relClean), mtimeMs: st.mtimeMs, size: st.size, content, readOnly: true };
  }

  private ref(rel: string, real: string): BrainNoteRef {
    const st = statSync(real);
    return { path: rel, title: titleOf(rel), mtimeMs: st.mtimeMs, size: st.size };
  }

  /** Directory entries with symlinks resolved and jailed. */
  private entries(dir: string, state: { blocked: number }): Array<{ name: string; real: string; dir: boolean }> {
    const out: Array<{ name: string; real: string; dir: boolean }> = [];
    let names: string[];
    try {
      names = readdirSync(dir).sort((a, b) => a.localeCompare(b));
    } catch {
      return out;
    }
    for (const name of names) {
      if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
      const abs = path.join(dir, name);
      let real = abs;
      try {
        if (lstatSync(abs).isSymbolicLink()) {
          real = realpathSync(abs);
          if (!isInside(this.realRoot!, real)) {
            state.blocked++;
            continue;
          }
        }
        const st = statSync(real);
        out.push({ name, real, dir: st.isDirectory() });
      } catch {
        state.blocked++;
      }
    }
    return out;
  }

  private walk(dir: string, rel: string, depth: number, notes: BrainNoteRef[], state: { count: number; truncated: boolean; blocked: number }, maxNotes: number): void {
    if (depth > (this.opts.maxDepth ?? 4)) return;
    for (const e of this.entries(dir, state)) {
      const childRel = rel + "/" + e.name;
      if (e.dir) this.walk(e.real, childRel, depth + 1, notes, state, maxNotes);
      else if (NOTE_EXT.test(e.name)) {
        if (state.count >= maxNotes) {
          state.truncated = true;
          return;
        }
        notes.push(this.ref(childRel, e.real));
        state.count++;
      }
    }
  }
}
