import { ConnectorRegistry } from "./registry.js";
import { createCodexConnector } from "./codex.js";
import { createCursorConnector } from "./cursor.js";
import { createClaudeConnector } from "./claude.js";
import { createNitroConnector } from "./nitro.js";
import { createCopilotConnector } from "./copilot.js";

export * from "./types.js";
export * from "./registry.js";
export * from "./hooks.js";
export { CliHarnessConnector, commandExists } from "./base.js";

export const BUILTIN_CONNECTORS = {
  codex: createCodexConnector,
  cursor: createCursorConnector,
  claude: createClaudeConnector,
  nitro: createNitroConnector,
  copilot: createCopilotConnector,
} as const;

/** Registry with the five built-in connectors (optionally filtered). */
export function createDefaultRegistry(opts: { simulate?: boolean; only?: string[] } = {}): ConnectorRegistry {
  const registry = new ConnectorRegistry();
  for (const [id, factory] of Object.entries(BUILTIN_CONNECTORS)) {
    if (opts.only && !opts.only.includes(id)) continue;
    registry.register(factory(opts.simulate));
  }
  return registry;
}
