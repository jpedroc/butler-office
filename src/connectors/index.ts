import { ConnectorRegistry } from "./registry.js";
import { createCodexConnector } from "./codex.js";
import { createCursorConnector } from "./cursor.js";
import { createClaudeConnector } from "./claude.js";
import { createNitroConnector } from "./nitro.js";
import { createCopilotConnector } from "./copilot.js";
import { createHermesConnector, type HermesOptions } from "./hermes.js";
import { createDeclarativeConnector, loadBrainConnectorDefs, validateConnectorDef, type DeclarativeConnectorDef } from "./custom.js";

export * from "./types.js";
export * from "./registry.js";
export * from "./hooks.js";
export * from "./custom.js";
export * from "./discovery.js";
export * from "./hermes.js";
export { CliHarnessConnector, commandExists, killProcessTree, resolveExecutablePath, resolveSpawnCommand } from "./base.js";

export const BUILTIN_CONNECTORS = {
  codex: createCodexConnector,
  cursor: createCursorConnector,
  claude: createClaudeConnector,
  nitro: createNitroConnector,
  copilot: createCopilotConnector,
} as const;

/** Per-harness CLI settings from butler-office.config.yaml ("harnesses:"). */
export type HarnessesConfig = Record<string, { cliCommand?: string; enabled?: boolean; timeoutMs?: number; sessionTimeoutMs?: number; toolsets?: string; provider?: string; model?: string }>;

/**
 * First-class connectors registered on demand (not part of the five defaults, so a
 * zero-code connector with the same id keeps working when they are off).
 * Hermes is on when harnesses.hermes is configured (enabled !== false) or butler.harness is "hermes".
 */
export const OPTIONAL_BUILTIN_CONNECTORS = {
  hermes: (simulate?: boolean, opts: HermesOptions = {}) => createHermesConnector(simulate, opts),
} as const;

export function registerOptionalBuiltins(
  registry: ConnectorRegistry,
  opts: { harnesses?: HarnessesConfig; butlerHarness?: string; simulate?: boolean },
): string[] {
  const added: string[] = [];
  for (const [id, factory] of Object.entries(OPTIONAL_BUILTIN_CONNECTORS)) {
    const cfg = opts.harnesses?.[id];
    const wanted = (cfg && cfg.enabled !== false) || opts.butlerHarness === id;
    if (!wanted || registry.get(id)) continue;
    registry.register(
      factory(opts.simulate, {
        ...(cfg?.cliCommand ? { cliCommand: cfg.cliCommand } : {}),
        ...(cfg?.provider ? { provider: cfg.provider } : {}),
        ...(cfg?.model ? { model: cfg.model } : {}),
        ...(cfg?.timeoutMs ? { timeoutMs: cfg.timeoutMs } : {}),
        ...(cfg?.sessionTimeoutMs ? { sessionTimeoutMs: cfg.sessionTimeoutMs } : {}),
      }),
    );
    added.push(id);
  }
  return added;
}

/**
 * Registers declarative (zero-code) connectors: first from butler-office.config.yaml,
 * then from <brain>/06-Setup/connectors/*.json (brain wins on the same id).
 * Invalid or conflicting definitions are reported and skipped — never fatal.
 */
export function registerDeclarativeConnectors(
  registry: ConnectorRegistry,
  opts: { brainDir?: string; configDefs?: unknown[]; simulate?: boolean },
): { loaded: string[]; errors: string[] } {
  const errors: string[] = [];
  const byId = new Map<string, { def: DeclarativeConnectorDef; origin: "config" | "brain" }>();
  for (const raw of opts.configDefs ?? []) {
    try {
      const def = validateConnectorDef(raw);
      byId.set(def.id, { def, origin: "config" });
    } catch (e) {
      errors.push("config: " + (e as Error).message);
    }
  }
  if (opts.brainDir) {
    const brain = loadBrainConnectorDefs(opts.brainDir);
    errors.push(...brain.errors);
    for (const def of brain.defs) byId.set(def.id, { def, origin: "brain" });
  }
  const loaded: string[] = [];
  for (const { def, origin } of byId.values()) {
    try {
      if (registry.get(def.id)) {
        if (registry.isBuiltin(def.id)) throw new Error("id reservado por conector embutido");
        continue;
      }
      registry.register(createDeclarativeConnector(def, { simulate: opts.simulate }), origin);
      if (def.enabled === false) registry.setEnabled(def.id, false);
      loaded.push(def.id);
    } catch (e) {
      errors.push(def.id + ": " + (e as Error).message);
    }
  }
  return { loaded, errors };
}

/** Built-ins + declarative connectors (config + brain). */
export function createRegistry(opts: { simulate?: boolean; brainDir?: string; configDefs?: unknown[] } = {}) {
  const registry = createDefaultRegistry({ simulate: opts.simulate });
  const result = registerDeclarativeConnectors(registry, opts);
  return { registry, ...result };
}

/** Registry with the five built-in connectors (optionally filtered). */
export function createDefaultRegistry(opts: { simulate?: boolean; only?: string[] } = {}): ConnectorRegistry {
  const registry = new ConnectorRegistry();
  for (const [id, factory] of Object.entries(BUILTIN_CONNECTORS)) {
    if (opts.only && !opts.only.includes(id)) continue;
    registry.register(factory(opts.simulate));
  }
  return registry;
}
