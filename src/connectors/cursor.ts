import { CURSOR_DISCOVERY } from "./discovery.js";
import { CliHarnessConnector } from "./base.js";
import { cursorHookTranslator } from "./hooks.js";

export const createCursorConnector = (simulate?: boolean) =>
  new CliHarnessConnector({
    id: "cursor",
    name: "Cursor",
    cliCommand: "cursor-agent",
    capabilities: ["code_edit", "frontend", "refactor", "docs"],
    hookTranslator: cursorHookTranslator, // .cursor/hooks.json
    avatar: { body: "#22262e", hair: "#f2f2f2", accent: "#7aa2f7", glyph: "⬛", badge: "CR" },
    buildArgs: (t) => ["-p", t.prompt],
    discovery: CURSOR_DISCOVERY,
    simulate,
  });
