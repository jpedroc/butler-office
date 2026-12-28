import { CLAUDE_DISCOVERY } from "./discovery.js";
import { CliHarnessConnector } from "./base.js";
import { claudeHookTranslator } from "./hooks.js";

export const createClaudeConnector = (simulate?: boolean) =>
  new CliHarnessConnector({
    id: "claude",
    name: "Claude Code",
    cliCommand: "claude",
    capabilities: ["code_review", "code_edit", "docs", "refactor"],
    hookTranslator: claudeHookTranslator, // .claude/settings.json
    avatar: { body: "#d97745", hair: "#6b3e26", accent: "#ffe8d6", glyph: "🟠", badge: "CL" },
    buildArgs: (t) => ["-p", t.prompt],
    discovery: CLAUDE_DISCOVERY,
    simulate,
  });
