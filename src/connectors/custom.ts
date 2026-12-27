import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { CliHarnessConnector } from "./base.js";
import type { TaskRequest } from "./types.js";
import type { DeclarativeConnectorDef } from "../shared/connectorPresets.js";

export type { DeclarativeConnectorDef } from "../shared/connectorPresets.js";
export { CONNECTOR_PRESETS } from "../shared/connectorPresets.js";

export class ConnectorDefError extends Error {}

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const CMD = /^[A-Za-z0-9._\/\\:-]+$/;
const HEX = /^#[0-9a-fA-F]{6}$/;

const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

const strList = (v: unknown, field: string): string[] => {
  if (v === undefined || v === null || v === "") return [];
  const arr = typeof v === "string" ? v.split(",") : v;
  if (!Array.isArray(arr)) throw new ConnectorDefError(field + " deve ser uma lista");
  return arr.map((x) => String(x).trim()).filter(Boolean);
};

/** Validates and normalises a declarative connector definition (from YAML, JSON, API or MCP). */
export function validateConnectorDef(raw: unknown): DeclarativeConnectorDef {
  if (!raw || typeof raw !== "object") throw new ConnectorDefError("definição de conector inválida");
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name.trim() : "";
  const cliCommand = typeof r.cliCommand === "string" ? r.cliCommand.trim() : "";
  if (!name) throw new ConnectorDefError("name é obrigatório");
  if (!cliCommand) throw new ConnectorDefError("cliCommand é obrigatório");
  if (!CMD.test(cliCommand)) throw new ConnectorDefError("cliCommand deve ser só o nome/caminho do binário (sem espaços ou operadores de shell)");
  const id = typeof r.id === "string" && r.id.trim() ? r.id.trim().toLowerCase() : slug(name);
  if (!SLUG.test(id)) throw new ConnectorDefError("id inválido: use letras minúsculas, números e hífen");
  const capabilities = strList(r.capabilities, "capabilities");
  if (!capabilities.length) capabilities.push("code_edit");
  const exclusiveCapabilities = strList(r.exclusiveCapabilities, "exclusiveCapabilities");
  for (const c of exclusiveCapabilities) if (!capabilities.includes(c)) capabilities.push(c);
  const argsTemplate = r.argsTemplate === undefined || r.argsTemplate === null || r.argsTemplate === "" ? ["{{prompt}}"] : strList(r.argsTemplate, "argsTemplate");
  if (!argsTemplate.length) argsTemplate.push("{{prompt}}");
  const color = typeof r.color === "string" && HEX.test(r.color.trim()) ? r.color.trim().toLowerCase() : colorFor(id);
  if (r.color !== undefined && r.color !== "" && !(typeof r.color === "string" && HEX.test(r.color.trim()))) throw new ConnectorDefError("color deve ser hex, ex.: #0ea5e9");
  const badgeRaw = typeof r.badge === "string" && r.badge.trim() ? r.badge.trim() : name.replace(/[^A-Za-z0-9]/g, "").slice(0, 2);
  const badge = badgeRaw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 2) || "??";
  return {
    id,
    name,
    cliCommand,
    argsTemplate,
    capabilities,
    exclusiveCapabilities,
    color,
    badge,
    enabled: r.enabled === undefined ? true : r.enabled === true || r.enabled === "true",
  };
}

/** Stable pleasant colour from the id when none is given. */
export function colorFor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  const s = 0.62, l = 0.5;
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, "0");
  };
  return "#" + f(0) + f(8) + f(4);
}

/** Replaces {{placeholders}} in an args template. Each arg stays ONE argv entry (no shell). */
export function renderArgs(template: string[], task: TaskRequest): string[] {
  const vars: Record<string, string> = {
    prompt: task.prompt,
    taskId: task.taskId,
    projectId: task.projectId,
    capabilities: task.capabilities.join(","),
    branch: task.branch ?? "",
    cwd: task.cwd ?? "",
  };
  return template.map((a) => a.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => vars[k] ?? ""));
}

const darker = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.round(v * 0.45).toString(16).padStart(2, "0");
  return "#" + c((n >> 16) & 255) + c((n >> 8) & 255) + c(n & 255);
};

/**
 * Builds a full HarnessConnector from data: CLI health check, simulation
 * fallback, capability routing and Butler-wrapper hooks come for free.
 */
export function createDeclarativeConnector(def: DeclarativeConnectorDef, opts: { simulate?: boolean } = {}): CliHarnessConnector {
  const d = validateConnectorDef(def);
  return new CliHarnessConnector({
    id: d.id,
    name: d.name,
    cliCommand: d.cliCommand,
    capabilities: d.capabilities,
    exclusiveCapabilities: d.exclusiveCapabilities,
    avatar: { body: d.color!, hair: darker(d.color!), accent: "#ffffff", glyph: "🔌", badge: d.badge },
    buildArgs: (t) => renderArgs(d.argsTemplate!, t),
    simulate: opts.simulate,
  });
}

export const connectorsDir = (brainDir: string) => path.join(brainDir, "06-Setup", "connectors");

/** Reads <brain>/06-Setup/connectors/*.json (invalid files are reported, not fatal). */
export function loadBrainConnectorDefs(brainDir: string): { defs: DeclarativeConnectorDef[]; errors: string[] } {
  const dir = connectorsDir(brainDir);
  const defs: DeclarativeConnectorDef[] = [];
  const errors: string[] = [];
  if (!existsSync(dir)) return { defs, errors };
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    try {
      const raw = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Record<string, unknown>;
      defs.push(validateConnectorDef({ id: f.replace(/\.json$/, ""), ...raw }));
    } catch (e) {
      errors.push(f + ": " + (e as Error).message);
    }
  }
  return { defs, errors };
}

export async function saveConnectorDef(brainDir: string, def: DeclarativeConnectorDef): Promise<string> {
  const dir = connectorsDir(brainDir);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, def.id + ".json");
  await writeFile(file, JSON.stringify(def, null, 2) + "\n");
  return file;
}

export async function deleteConnectorDef(brainDir: string, id: string): Promise<boolean> {
  const file = path.join(connectorsDir(brainDir), id + ".json");
  if (!existsSync(file)) return false;
  await rm(file);
  return true;
}
