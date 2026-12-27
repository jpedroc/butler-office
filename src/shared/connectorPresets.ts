/**
 * Declarative (zero-code) harness connector definition. Pure data: shared by
 * the server loader, the API/MCP and the web UI presets.
 */
export interface DeclarativeConnectorDef {
  /** Slug, e.g. "opencode". */
  id: string;
  name: string;
  /** Binary on PATH, e.g. "opencode". */
  cliCommand: string;
  /** Args with placeholders: {{prompt}} {{taskId}} {{projectId}} {{capabilities}} {{branch}} {{cwd}}. Default ["{{prompt}}"]. */
  argsTemplate?: string[];
  capabilities: string[];
  exclusiveCapabilities?: string[];
  /** Uniform colour (hex) in the pixel-art office. */
  color?: string;
  /** 2-letter badge on nameplates. */
  badge?: string;
  enabled?: boolean;
}

/** One-click presets shown in the UI. Edit freely: they are just data. */
export const CONNECTOR_PRESETS: DeclarativeConnectorDef[] = [
  {
    id: "opencode",
    name: "OpenCode",
    cliCommand: "opencode",
    argsTemplate: ["run", "{{prompt}}"],
    capabilities: ["code_edit", "refactor", "tests", "docs"],
    color: "#0ea5e9",
    badge: "OC",
    enabled: true,
  },
  {
    id: "hermes",
    name: "Hermes",
    cliCommand: "hermes",
    argsTemplate: ["chat", "-q", "{{prompt}}"],
    capabilities: ["code_edit", "docs", "research"],
    color: "#c026d3",
    badge: "HM",
    enabled: true,
  },
];
