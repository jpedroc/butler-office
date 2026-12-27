import { CliHarnessConnector } from "./base.js";

export const createCopilotConnector = (simulate?: boolean) =>
  new CliHarnessConnector({
    id: "copilot",
    name: "Copilot",
    cliCommand: "copilot",
    capabilities: ["code_edit", "devops", "tests", "docs"],
    avatar: { body: "#8957e5", hair: "#3a3a3a", accent: "#c9b6ff", glyph: "🟣" },
    buildArgs: (t) => ["-p", t.prompt],
    simulate,
  });
