#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { createRegistry } from "../connectors/index.js";
import { OfficeBus } from "../server/bus.js";
import { loadConfig } from "../server/config.js";

const arg = (name: string) => {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const config = loadConfig();
const dir = path.resolve(arg("dir") ?? process.cwd());
// Hooks come from the brain: --brain, or the target itself if it is a brain, or the configured brain.
const brain = arg("brain") ?? (existsSync(path.join(dir, "06-Setup", "hooks")) ? dir : config.stateDir);
const harnesses = arg("harness")?.split(",").map((s) => s.trim()).filter(Boolean);

const bus = new OfficeBus(path.resolve(brain), createRegistry({ brainDir: path.resolve(brain), configDefs: config.connectors }).registry);
const { results } = await bus.syncHooks({ dir, harnesses, dryRun: process.argv.includes("--dry-run") });

console.log("🪝 Hooks canônicos de " + path.resolve(brain) + " → " + dir + (process.argv.includes("--dry-run") ? " (dry-run)" : ""));
for (const r of results) {
  const native = r.entries.filter((e) => e.mode === "native");
  const wrapper = r.entries.filter((e) => e.mode === "butler-wrapper");
  console.log("\n" + r.harness + ": " + native.length + " nativo(s), " + wrapper.length + " via wrapper Butler");
  for (const e of native) console.log("   ✓ " + e.event + " → " + e.nativeEvent + " em " + r.nativeFile + " (" + e.name + ")");
  for (const e of wrapper) console.log("   ↻ " + e.event + " → wrapper Butler (" + e.name + ")");
  if (r.written.length) console.log("   arquivos: " + r.written.join(", "));
}
