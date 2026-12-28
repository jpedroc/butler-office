import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { seedDemo } from "./demo.js";
import { assertLoopbackBind, loadOrCreateToken } from "./security.js";
import { initBrain, DEMO_PROJECTS } from "../setup/initBrain.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const isDev = import.meta.url.endsWith(".ts");
const config = loadConfig();

// Loopback only: refuse 0.0.0.0, LAN/public IPs and tunnels before touching anything.
try {
  assertLoopbackBind(config.host);
} catch (e) {
  console.error("⛔ " + (e as Error).message);
  process.exit(1);
}

// Writable Butler state. Real mode: ONLY dataDir (the second brain is never written).
// Demo mode: the bundled demo-brain gets its generic projects.
const init = config.demo
  ? await initBrain(config.stateDir, { projects: DEMO_PROJECTS })
  : await initBrain(config.stateDir, { projects: [], setupOnly: true });

const auth = loadOrCreateToken(config.dataDir);
const webDir = isDev ? undefined : path.resolve(here, "../../web");
const { app, bus } = createApp({
  brainDir: config.stateDir,
  mode: config.mode,
  vaultDir: config.brainDir,
  dataDir: config.dataDir,
  auth,
  port: config.port,
  bindHost: config.host,
  simulate: config.simulate,
  configConnectors: config.connectors,
  simulatedDelayMs: Number(process.env.BUTLER_SIM_DELAY_MS ?? 45000),
  butler: config.butler,
  discovery: config.discovery,
  harnesses: config.harnesses,
  webDir,
});

// Demo data only in demo mode. Nothing runs automatically: no bootstrap, no harness CLI, no pipe.
if (config.demo) await seedDemo(bus);

if (isDev) {
  const { createServer } = await import("vite");
  const vite = await createServer({ configFile: path.resolve(here, "../../vite.config.ts"), server: { middlewareMode: true }, appType: "spa" });
  app.use(vite.middlewares);
}

const server = app.listen(config.port, config.host, () => {
  console.log("🏢 Butler Office em http://" + config.host + ":" + config.port + (isDev ? " (dev)" : "") + " · modo " + config.mode);
  if (config.demo) console.log("🧪 Demo: " + config.stateDir + " — " + init.created.length + " criados, " + init.skipped.length + " mantidos");
  else console.log("🧠 Segundo cérebro (somente leitura): " + (config.brainDir ?? "não configurado") + " · 💾 dados do Butler: " + config.dataDir);
  if (auth.source === "env") console.log("🔑 Token: definido em BUTLER_AUTH_TOKEN");
  else console.log("🔑 Token de acesso" + (auth.source === "generated" ? " (novo, salvo em " + auth.file + " com 0600)" : " (" + auth.file + ")") + ": " + auth.token);
  console.log("🚌 Office Bus MCP: POST http://" + config.host + ":" + config.port + "/mcp (Authorization: Bearer <token>)");
});
server.on("error", (e) => {
  console.error("⛔ " + e.message);
  process.exit(1);
});
