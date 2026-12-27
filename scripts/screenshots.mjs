// Captures the 4 README screenshots with a real Chromium and fails on any
// console error or failed network request.
// Usage: npm run build && npm start (in another terminal), then:
//   CHROME_PATH=/path/to/chrome OUT_DIR=./prints npm run screenshots
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import path from "node:path";

const base = process.env.BASE_URL ?? "http://127.0.0.1:4747";
const out = path.resolve(process.env.OUT_DIR ?? "prints");
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const problems = [];
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") problems.push("console." + m.type() + ": " + m.text()); });
page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
page.on("requestfailed", (r) => problems.push("requestfailed: " + r.url()));
page.on("response", (r) => { if (r.status() >= 400) problems.push("http " + r.status() + ": " + r.url()); });

const shots = [
  ["escritorio", "01-escritorio-pixel-art.png", async () => {
    await page.waitForSelector("canvas.office-canvas");
    await page.waitForSelector(".agent-row");
    await page.locator(".agent-row").first().getByRole("button", { name: "Ver log" }).click();
  }],
  ["projetos", "02-projetos-conectores.png", async () => page.waitForSelector(".connector")],
  ["agentes", "03-agentes-skills.png", async () => page.waitForSelector(".filters")],
  ["hooks", "04-hooks-gates.png", async () => page.waitForSelector(".group")],
];

await page.goto(base + "/", { waitUntil: "networkidle" });
for (const [tab, file, ready] of shots) {
  const label = { escritorio: "Escritório", projetos: "Projetos & Conectores", agentes: "Agentes & Skills", hooks: "Hooks & Gates" }[tab];
  await page.getByRole("tab", { name: label }).click();
  await ready();
  await page.waitForTimeout(tab === "escritorio" ? 2500 : 600);
  await page.screenshot({ path: path.join(out, file), fullPage: false });
  console.log("saved", path.join(out, file));
}
await browser.close();
if (problems.length) {
  console.error("Problems found:\n" + problems.join("\n"));
  process.exit(1);
}
console.log("0 console errors, 0 failed requests");
