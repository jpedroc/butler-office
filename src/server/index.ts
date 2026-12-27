import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { seedDemo } from "./demo.js";
import { initBrain, DEMO_PROJECTS } from "../setup/initBrain.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const isDev = import.meta.url.endsWith(".ts");
const config = loadConfig();

// Non-destructive: only missing files are created.
const init = await initBrain(config.brainDir, { projects: config.demo ? DEMO_PROJECTS : [] });

const webDir = isDev ? undefined : path.resolve(here, "../../web");
const { app, bus } = createApp({ brainDir: config.brainDir, simulate: config.simulate, configConnectors: config.connectors, simulatedDelayMs: Number(process.env.BUTLER_SIM_DELAY_MS ?? 45000), webDir });

if (config.demo) await seedDemo(bus);

if (isDev) {
  const { createServer } = await import("vite");
  const vite = await createServer({ configFile: path.resolve(here, "../../vite.config.ts"), server: { middlewareMode: true }, appType: "spa" });
  app.use(vite.middlewares);
}

app.listen(config.port, config.host, () => {
  console.log("🏢 Butler Office em http://" + config.host + ":" + config.port + (isDev ? " (dev)" : ""));
  console.log("🧠 Segundo cérebro: " + config.brainDir + (config.demo ? " (demo)" : "") + " — " + init.created.length + " criados, " + init.skipped.length + " mantidos");
  console.log("🚌 Office Bus MCP: POST http://" + config.host + ":" + config.port + "/mcp");
});
