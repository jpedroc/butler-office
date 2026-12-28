// Real-mode screenshots (11, 12): logs in with the local token, asks the Butler
// "Onde paramos e qual sessão eu retomo?" and opens one note read-only.
// Fails on any console error/warning, failed request or HTTP >= 400.
// Usage: BUTLER_TOKEN=<token> CHROME_PATH=/path/to/chrome OUT_DIR=./prints node scripts/screenshots-real.mjs
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import path from "node:path";

const base = process.env.BASE_URL ?? "http://127.0.0.1:4747";
const out = path.resolve(process.env.OUT_DIR ?? "prints");
const token = process.env.BUTLER_TOKEN;
const note = process.env.NOTE_PATH ?? "02-Projetos/checkout-pagamentos.md";
if (!token) throw new Error("defina BUTLER_TOKEN");
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
const problems = [];
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") problems.push("console." + m.type() + ": " + m.text()); });
page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
page.on("requestfailed", (r) => problems.push("requestfailed: " + r.url()));
page.on("response", (r) => { if (r.status() >= 400) problems.push("http " + r.status() + ": " + r.url()); });

await page.goto(base + "/", { waitUntil: "networkidle" });
await page.locator("#token").fill(token);
await page.getByRole("button", { name: /Entrar/ }).click();
await page.getByRole("tab", { name: /Frentes & Mordomo/ }).waitFor();
await page.locator(".wf-room .wf-session").first().waitFor();
await page.locator(".persona-badge").waitFor();

// 11 — Frentes (existing Claude + Codex), Sem vínculo, Butler answer
await page.getByRole("button", { name: /Onde paramos e qual sessão eu retomo/ }).click();
await page.locator(".butler-answer .recommendation").waitFor();
await page.waitForTimeout(400);
const layout = await page.locator(".frentes-layout").boundingBox();
await page.screenshot({
  path: path.join(out, "11-modo-real-frentes-e-mordomo.png"),
  fullPage: true,
  clip: { x: 0, y: 0, width: 1440, height: layout.y + layout.height + 16 },
});
console.log("saved 11");

// 12 — read-only note viewer + discovery report + security (composite of real elements)
const discovery = await page.locator(".card", { hasText: "Painel de Descoberta por Harness" }).screenshot();
const security = await page.locator(".card", { hasText: "Segurança local" }).screenshot();
await page.getByRole("button", { name: "Abrir Notas do Acervo" }).click();
await page.locator(".acervo-tree").waitFor();
await page.getByRole("button", { name: note.split("/").slice(1).join("/") }).click();
await page.locator(".note-view pre").waitFor();
await page.waitForTimeout(300);
const drawer = await page.locator(".acervo").screenshot();
const img = (b, label, w) => '<figure style="width:' + w + 'px"><figcaption>' + label + '</figcaption><img data-w="' + w + '" src="data:image/png;base64,' + b.toString("base64") + '"></figure>';
const comp = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2 });
await comp.setContent(
  "<style>body{margin:0;padding:18px;background:repeating-linear-gradient(45deg,#2b2438 0 8px,#2f2740 8px 16px);font-family:system-ui,sans-serif;display:flex;gap:18px;align-items:flex-start}" +
    "figure{margin:0 0 14px}figcaption{color:#ffd166;font-weight:700;margin:0 0 6px;font-size:14px}img{display:block;width:100%}.col{display:flex;flex-direction:column}</style>" +
    '<div class="col">' + img(drawer, "📚 Notas do Acervo · nota aberta sob demanda, somente leitura", 640) + "</div>" +
    '<div class="col">' + img(discovery, "🔎 Painel de Descoberta por Harness", 790) + img(security, "🛡️ Segurança local (login por token feito no Chromium)", 790) + "</div>",
);
await comp.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
await comp.screenshot({ path: path.join(out, "12-acervo-readonly-e-descoberta.png"), fullPage: true });
await comp.close();
console.log("saved 12");

await browser.close();
if (problems.length) {
  console.error("Problems found:\n" + problems.join("\n"));
  process.exit(1);
}
console.log("0 console errors, 0 failed requests");
