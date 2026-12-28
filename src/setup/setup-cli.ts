#!/usr/bin/env node
import { createRegistry } from "../connectors/index.js";
import { loadConfig } from "../server/config.js";
import { discoverAndBootstrap } from "./discover.js";

const arg = (name: string) => {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const config = loadConfig();
const brainDir = arg("brain") ?? config.stateDir;
const projectsDir = arg("projects");
if (!projectsDir) {
  console.error("Uso: npm run setup -- --projects <pasta-de-projetos> [--brain <segundo-cerebro>] [--harness claude] [--no-ai]");
  process.exit(1);
}

const res = await discoverAndBootstrap({
  brainDir,
  projectsDir,
  registry: createRegistry({ brainDir, configDefs: config.connectors }).registry,
  harness: arg("harness"),
  ai: !process.argv.includes("--no-ai"),
});

console.log("🧠 Segundo cérebro: " + res.brainDir);
console.log("🏃 Runners: " + res.runners.map((r) => (r.installed ? "✓ " : "✗ ") + r.id).join("  "));
console.log("📁 Repositórios (" + res.repos.length + "):");
for (const r of res.repos) console.log("   - " + r.name + " [" + r.stack.join(", ") + "] " + r.branch + (r.commits[0] ? " · " + r.commits[0].subject : ""));
console.log("🤖 Modo: " + (res.mode === "ai" ? "IA via " + res.harness : "heurístico (nenhum runner instalado ou --no-ai)"));
console.log("📝 " + res.summary);
console.log("   notas criadas: " + res.notes.created.length + " · mantidas: " + res.notes.skipped.length);
console.log("📜 skills em rascunho: " + (res.draftSkills.map((s) => s.name).join(", ") || "-"));
console.log("👥 agentes recomendados (desligados): " + (res.recommendedAgents.map((a) => a.name).join(", ") || "-"));
