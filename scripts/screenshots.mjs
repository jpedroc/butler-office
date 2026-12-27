// Captures the README screenshots with a real Chromium and fails on any
// console error or failed network request.
// Usage: npm run build && npm start (in another terminal), then:
//   CHROME_PATH=/path/to/chrome OUT_DIR=./prints [SETUP_PROJECTS_DIR=~/projetos] npm run screenshots
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import path from "node:path";

const base = process.env.BASE_URL ?? "http://127.0.0.1:4747";
const out = path.resolve(process.env.OUT_DIR ?? "prints");
const setupDir = process.env.SETUP_PROJECTS_DIR;
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const problems = [];
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") problems.push("console." + m.type() + ": " + m.text()); });
page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
page.on("requestfailed", (r) => problems.push("requestfailed: " + r.url()));
page.on("response", (r) => { if (r.status() >= 400) problems.push("http " + r.status() + ": " + r.url()); });

const shots = [
  ["Escritório", "01-escritorio-pixel-art.png", false, async () => {
    await page.waitForSelector("canvas.office-canvas");
    await page.waitForSelector(".agent-row");
    await page.locator(".agent-row").nth(1).getByRole("button", { name: "Ver log" }).click();
    await page.waitForTimeout(2500);
  }],
  ["Projetos & Conectores", "02-projetos-conectores.png", true, async () => {
    await page.waitForSelector(".connector");
    if (setupDir) {
      await page.getByLabel("Pasta de projetos").fill(setupDir);
      await page.getByRole("button", { name: "✨ Detectar e preencher com IA" }).click();
      await page.waitForSelector(".setup-result .summary", { timeout: 30000 });
      await page.waitForTimeout(3000); // let the toast fade
    }
  }],
  ["Agentes & Skills", "03-agentes-skills.png", true, async () => page.waitForSelector(".filters")],
  ["Hooks & Gates", "04-hooks-gates.png", true, async () => {
    await page.waitForSelector(".group");
    await page.getByRole("button", { name: "🔄 Sincronizar hooks" }).click();
    await page.waitForSelector(".sync-result");
    await page.waitForTimeout(3000);
  }],
  ["Projetos & Conectores", "05-conectores-declarativos.png", true, async () => {
    // zero-code connector: 1-click OpenCode preset
    await page.waitForSelector(".connector");
    const preset = page.getByRole("button", { name: /OpenCode/ }).first();
    if (await preset.isEnabled()) await preset.click();
    await page.locator(".connector", { hasText: "OpenCode" }).waitFor();
    await page.getByRole("button", { name: "+ Adicionar conector (sem código)" }).click();
    await page.getByPlaceholder("Nome (ex.: OpenCode)").fill("Meu Harness");
    await page.getByPlaceholder("Comando CLI (ex.: opencode)").fill("meu-harness");
    await page.waitForTimeout(3500); // let the toast fade
  }],
  ["Escritório", "06-escritorio-opencode.png", false, async () => {
    await page.waitForSelector("canvas.office-canvas");
    await page.locator(".legend-item", { hasText: "OpenCode" }).waitFor();
    const box = await page.locator("canvas.office-canvas").boundingBox();
    if (box) await page.mouse.click(box.x + box.width * (240 / 480), box.y + box.height * (60 / 272));
    await page.getByLabel("Harness").selectOption("opencode");
    await page.getByRole("button", { name: "+ Sessão" }).click();
    await page.waitForTimeout(9000);
  }],
  ["Pipes", "07-pipes-visuais.png", true, async () => {
    await page.waitForSelector(".track-step");
    await page.locator(".run-chip", { hasText: "Checkout mobile v2" }).click();
    await page.locator(".track-step.running").first().waitFor();
    await page.locator(".tpl").first().waitFor();
    await page.locator(".run-history li").first().waitFor();
    await page.getByLabel("Feedback / comentário para o agente").fill("Faltou tratar timeout do gateway de pagamento no checkout");
    const target = await page.getByLabel("Destino ao pedir ajuste").inputValue();
    if (target !== "codar") throw new Error("destino esperado codar, veio " + target);
    await page.getByRole("button", { name: "+ Novo pipe" }).last().click();
    await page.getByPlaceholder("Nome do pipe").fill("Release Web");
    await page.getByRole("button", { name: "+ Etapa" }).click();
    await page.getByLabel("Etapa 3").fill("Publicar");
    await page.getByLabel("Harness da etapa").nth(2).selectOption("copilot");
    await page.locator(".gate-toggle input").nth(2).check();
    await page.waitForTimeout(1200);
  }],
  ["Escritório", "08-escritorio-com-pipe.png", false, async () => {
    await page.waitForSelector("canvas.office-canvas");
    const box = await page.locator("canvas.office-canvas").boundingBox();
    if (box) await page.mouse.click(box.x + box.width * (240 / 480), box.y + box.height * (60 / 272));
    await page.locator(".pipe-strip").first().waitFor();
    await page.waitForTimeout(2500);
  }],
];

await page.goto(base + "/", { waitUntil: "networkidle" });
// ONLY=05,06 captures just those prefixes
const only = process.env.ONLY ? process.env.ONLY.split(",") : null;
for (const [label, file, full, ready] of shots) {
  if (only && !only.some((p) => file.startsWith(p))) continue;
  await page.getByRole("tab", { name: label }).click();
  await ready();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, file), fullPage: full });
  console.log("saved", path.join(out, file));
}
await browser.close();
if (problems.length) {
  console.error("Problems found:\n" + problems.join("\n"));
  process.exit(1);
}
console.log("0 console errors, 0 failed requests");
