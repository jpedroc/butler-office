import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Canonical hooks are defined once (06-Setup/hooks/*.json) and translated by
 * each harness connector into its native config — or run by the Butler Office
 * wrapper around the CLI when the harness has no native hook support.
 */
export type CanonicalEvent = "sessionStart" | "postToolUse" | "postToolUseFailure" | "preCompact" | "stop" | "handoff";

export interface CanonicalHook {
  id: string;
  name: string;
  event: CanonicalEvent;
  action: string;
  /** Optional shell command. Defaults to an echo of the action (context reminder). */
  command?: string;
  enabled: boolean;
  /** "all" or specific harness ids. */
  harnesses: "all" | string[];
}

export type HookMode = "native" | "butler-wrapper";

export interface HookExportEntry {
  hookId: string;
  name: string;
  event: CanonicalEvent;
  mode: HookMode;
  /** Native event name when mode === "native". */
  nativeEvent?: string;
  command: string;
}

export interface HookExport {
  harness: string;
  /** Native config file (relative to the target dir), if the harness has one. */
  nativeFile?: string;
  /** Wrapper manifest used by Butler Office (relative to the target dir). */
  wrapperFile: string;
  entries: HookExportEntry[];
  /** Rendered native config (merged with existing content on sync). */
  nativeConfig?: unknown;
}

export interface HookSyncResult extends HookExport {
  written: string[];
  dryRun: boolean;
}

/** How a connector maps canonical hooks to its native format. */
export interface HookTranslator {
  /** Native file relative to the project dir, e.g. ".claude/settings.json". */
  file?: string;
  /** canonical event -> native event name. Missing events fall back to the wrapper. */
  events: Partial<Record<CanonicalEvent, string>>;
  /** Merges Butler-managed entries into existing native config (keeps user entries). */
  render?: (existing: Record<string, unknown>, entries: HookExportEntry[]) => Record<string, unknown>;
}

export const BUTLER_MARKER = "butler-office:";

export const hookTargets = (hook: CanonicalHook, harness: string) =>
  hook.enabled && (hook.harnesses === "all" || hook.harnesses.includes(harness));

export const hookCommand = (h: CanonicalHook) =>
  (h.command?.trim() || "echo " + JSON.stringify("[butler] " + h.name + ": " + h.action)) + " # " + BUTLER_MARKER + h.id;

const isButlerCommand = (v: unknown) => typeof v === "string" && v.includes(BUTLER_MARKER);

/** Claude Code: .claude/settings.json -> { hooks: { Event: [{ matcher, hooks: [{ type, command }] }] } } */
export const claudeHookTranslator: HookTranslator = {
  file: ".claude/settings.json",
  events: { sessionStart: "SessionStart", postToolUse: "PostToolUse", postToolUseFailure: "PostToolUseFailure", preCompact: "PreCompact", stop: "Stop" },
  render(existing, entries) {
    const hooks: Record<string, unknown[]> = { ...((existing.hooks as Record<string, unknown[]>) ?? {}) };
    for (const ev of Object.keys(hooks)) {
      hooks[ev] = (hooks[ev] ?? [])
        .map((group) => {
          const g = group as { hooks?: { command?: string }[] };
          return { ...g, hooks: (g.hooks ?? []).filter((h) => !isButlerCommand(h.command)) };
        })
        .filter((g) => g.hooks.length > 0);
      if (!hooks[ev]!.length) delete hooks[ev];
    }
    for (const e of entries) {
      const ev = e.nativeEvent!;
      hooks[ev] = [...(hooks[ev] ?? []), { matcher: "", hooks: [{ type: "command", command: e.command }] }];
    }
    return { ...existing, hooks };
  },
};

/** Cursor: .cursor/hooks.json -> { version: 1, hooks: { event: [{ command }] } } */
export const cursorHookTranslator: HookTranslator = {
  file: ".cursor/hooks.json",
  events: { sessionStart: "sessionStart", postToolUse: "afterFileEdit", stop: "stop" },
  render(existing, entries) {
    const hooks: Record<string, { command?: string }[]> = { ...((existing.hooks as Record<string, { command?: string }[]>) ?? {}) };
    for (const ev of Object.keys(hooks)) {
      hooks[ev] = (hooks[ev] ?? []).filter((h) => !isButlerCommand(h.command));
      if (!hooks[ev]!.length) delete hooks[ev];
    }
    for (const e of entries) hooks[e.nativeEvent!] = [...(hooks[e.nativeEvent!] ?? []), { command: e.command }];
    return { version: 1, ...existing, hooks };
  },
};

/** No native hooks: everything runs through the Butler Office wrapper. */
export const wrapperHookTranslator: HookTranslator = { events: {} };

export function exportHooksWith(harness: string, translator: HookTranslator, hooks: CanonicalHook[]): HookExport {
  const entries: HookExportEntry[] = hooks
    .filter((h) => hookTargets(h, harness))
    .map((h) => {
      const native = translator.file ? translator.events[h.event] : undefined;
      return native
        ? { hookId: h.id, name: h.name, event: h.event, mode: "native" as const, nativeEvent: native, command: hookCommand(h) }
        : { hookId: h.id, name: h.name, event: h.event, mode: "butler-wrapper" as const, command: hookCommand(h) };
    });
  const nativeEntries = entries.filter((e) => e.mode === "native");
  return {
    harness,
    nativeFile: translator.file,
    wrapperFile: ".butler-office/hooks/" + harness + ".wrapper.json",
    entries,
    nativeConfig: translator.file && translator.render ? translator.render({}, nativeEntries) : undefined,
  };
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  } catch {
    throw new Error("JSON inválido em " + file + " — corrija antes de sincronizar (nada foi alterado).");
  }
}

/**
 * Writes the native config (merging with what is there, never deleting user
 * hooks) and the wrapper manifest Butler Office uses around the CLI.
 */
export async function syncHooksWith(
  harness: string,
  translator: HookTranslator,
  targetDir: string,
  hooks: CanonicalHook[],
  opts: { dryRun?: boolean } = {},
): Promise<HookSyncResult> {
  const exp = exportHooksWith(harness, translator, hooks);
  const written: string[] = [];
  const nativeEntries = exp.entries.filter((e) => e.mode === "native");
  const wrapperEntries = exp.entries.filter((e) => e.mode === "butler-wrapper");
  let nativeConfig = exp.nativeConfig;
  if (translator.file && translator.render) {
    const file = path.join(targetDir, translator.file);
    const existing = await readJson(file);
    const hadButler = JSON.stringify(existing).includes(BUTLER_MARKER);
    nativeConfig = translator.render(existing, nativeEntries);
    if (!opts.dryRun && (nativeEntries.length || hadButler)) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(nativeConfig, null, 2) + "\n");
      written.push(translator.file);
    }
  }
  const wrapperPath = path.join(targetDir, exp.wrapperFile);
  if (!opts.dryRun && (wrapperEntries.length || existsSync(wrapperPath))) {
    await mkdir(path.dirname(wrapperPath), { recursive: true });
    const manifest = {
      harness,
      generatedBy: "butler-office",
      note: "Hooks executados pelo Butler Office antes/depois de invocar a CLI (o harness não tem hook nativo para estes eventos).",
      hooks: wrapperEntries.map((e) => ({ id: e.hookId, name: e.name, event: e.event, command: e.command })),
    };
    await writeFile(wrapperPath, JSON.stringify(manifest, null, 2) + "\n");
    written.push(exp.wrapperFile);
  }
  return { ...exp, nativeConfig, written, dryRun: !!opts.dryRun };
}
