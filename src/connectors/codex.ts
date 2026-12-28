import { CODEX_DISCOVERY } from "./discovery.js";
import { CliHarnessConnector } from "./base.js";

export const createCodexConnector = (simulate?: boolean) =>
  new CliHarnessConnector({
    id: "codex",
    name: "Codex",
    cliCommand: "codex",
    capabilities: ["code_edit", "api_backend", "tests", "refactor"],
    // Codex has no lifecycle hooks: Butler Office runs them around the CLI (butler-wrapper).
    avatar: { body: "#3fa34d", hair: "#2b2b2b", accent: "#d8f3dc", glyph: "🟢", badge: "CX" },
    buildArgs: (t) => ["exec", t.prompt],
    discovery: CODEX_DISCOVERY,
    simulate,
  });
