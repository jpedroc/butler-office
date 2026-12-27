import { CliHarnessConnector } from "./base.js";

/**
 * Nitro is invoked through its own CLI ("nitro run ...") and OWNS the exclusive
 * capabilities below: any task that asks for them is routed here automatically.
 */
export const createNitroConnector = (simulate?: boolean) =>
  new CliHarnessConnector({
    id: "nitro",
    name: "Nitro",
    cliCommand: "nitro",
    capabilities: ["mobile_emulator", "internal_integrations", "tests", "code_edit"],
    exclusiveCapabilities: ["mobile_emulator", "internal_integrations"],
    avatar: { body: "#f4c430", hair: "#1d3557", accent: "#e63946", glyph: "⚡" },
    buildArgs: (t) => ["run", "--task", t.prompt, ...(t.capabilities.length ? ["--cap", t.capabilities.join(",")] : [])],
    simulate,
  });
