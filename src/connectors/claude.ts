import { CliHarnessConnector } from "./base.js";

export const createClaudeConnector = (simulate?: boolean) =>
  new CliHarnessConnector({
    id: "claude",
    name: "Claude Code",
    cliCommand: "claude",
    capabilities: ["code_review", "code_edit", "docs", "refactor"],
    avatar: { body: "#d97745", hair: "#6b3e26", accent: "#ffe8d6", glyph: "🟠" },
    buildArgs: (t) => ["-p", t.prompt],
    simulate,
  });
