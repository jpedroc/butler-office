#!/usr/bin/env node
import { initBrain, DEMO_PROJECTS } from "./initBrain.js";
import { loadConfig } from "../server/config.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const config = loadConfig();
const dir = arg("dir") ?? config.brainDir;
const withDemo = process.argv.includes("--demo") || (!arg("dir") && config.demo);

const res = await initBrain(dir, { projects: withDemo ? DEMO_PROJECTS : [] });
console.log("Segundo cérebro em: " + res.dir);
console.log("  criados:   " + res.created.length);
for (const f of res.created) console.log("    + " + f);
console.log("  mantidos (já existiam, não sobrescritos): " + res.skipped.length);
for (const f of res.skipped) console.log("    = " + f);
