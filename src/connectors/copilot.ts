import { COPILOT_DISCOVERY } from "./discovery.js";
import { CliHarnessConnector } from "./base.js";

export const createCopilotConnector = (simulate?: boolean) =>
  new CliHarnessConnector({
    id: "copilot",
    name: "Copilot",
    cliCommand: "copilot",
    capabilities: ["code_edit", "devops", "tests", "docs"],
    // No native lifecycle hooks exported yet: butler-wrapper.
    avatar: { body: "#8957e5", hair: "#3a3a3a", accent: "#c9b6ff", glyph: "🟣", badge: "CP" },
    buildArgs: (t) => ["-p", t.prompt],
    discovery: COPILOT_DISCOVERY,
    simulate,
  });
