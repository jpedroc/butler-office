import { CliHarnessConnector } from "./base.js";

export const createCodexConnector = (simulate?: boolean) =>
  new CliHarnessConnector({
    id: "codex",
    name: "Codex",
    cliCommand: "codex",
    capabilities: ["code_edit", "api_backend", "tests", "refactor"],
    avatar: { body: "#3fa34d", hair: "#2b2b2b", accent: "#d8f3dc", glyph: "🟢" },
    buildArgs: (t) => ["exec", t.prompt],
    simulate,
  });
