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
];

await page.goto(base + "/", { waitUntil: "networkidle" });
for (const [label, file, full, ready] of shots) {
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
