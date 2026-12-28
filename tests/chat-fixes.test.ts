import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server/app";
import { buildButlerPrompt, butlerNowLine, HERMES_BUTLER_TIMEOUT_MS } from "../src/server/butler";
import { initBrain } from "../src/setup/initBrain";
import request from "./authRequest";

async function realApp(adapterAsk: (q: string) => Promise<string>) {
  const data = mkdtempSync(path.join(os.tmpdir(), "butler-chatfix-"));
  await initBrain(data, { projects: [], setupOnly: true });
  return createApp({
    brainDir: data,
    mode: "real",
    vaultDir: null,
    dataDir: data,
    simulate: true,
    pipeAutoRun: false,
    butler: {
      harness: "hermes",
      allowHarnessCall: true,
      adapter: { id: "hermes", ask: async ({ question }) => adapterAsk(question) },
    },
  });
}

describe("Butler prompt clock + Escritório conversation in real mode", () => {
  it("puts the machine clock in the Hermes prompt and defaults to a 90s timeout", () => {
    const fixed = new Date("2026-12-28T13:38:00Z");
    const p = buildButlerPrompt({ facts: [{ kind: "gap", label: "fato" }], question: "qual a data de hoje?", now: fixed });
    expect(p).toContain(butlerNowLine(fixed));
    expect(p).toContain("Agora (relógio desta máquina)");
    expect(p).toContain("2026-12-28T13:38:00.000Z");
    expect(p).toContain("Pergunta: qual a data de hoje?");
    expect(HERMES_BUTLER_TIMEOUT_MS).toBe(90_000);
  });

  it("Escritório POST /api/chat answers conversation through the Butler harness", async () => {
    const { app } = await realApp(async (q) => "Hoje é 28/12/2026. Pergunta: " + q);
    const r = await request(app).post("/api/chat").send({ projectId: "", message: "qual a data de hoje?" }).expect(200);
    expect(r.body.conversation).toBe(true);
    expect(r.body.reply).toContain("28/12/2026");
    expect(r.body.reply).not.toMatch(/Nenhum projeto cadastrado/);
    expect(r.body.butler.harness).toMatchObject({ id: "hermes", called: true });
  });

  it("Escritório POST /api/chat surfaces the harness failure reason instead of swallowing it", async () => {
    const { app } = await realApp(async () => {
      throw new Error("timeout após 90000 ms");
    });
    const r = await request(app).post("/api/chat").send({ projectId: "", message: "qual a data de hoje?" }).expect(200);
    expect(r.body.reply).toMatch(/não respondeu/);
    expect(r.body.reply).toMatch(/timeout após 90000 ms/);
    expect(r.body.butler.harness.called).toBe(false);
  });

  it("keeps explicit action commands on the command handler", async () => {
    const { app } = await realApp(async () => "NAO DEVERIA RESPONDER");
    const r = await request(app).post("/api/chat").send({ projectId: "", message: "criar skill Rodar lint: antes do PR" }).expect(200);
    expect(r.body.conversation).toBeUndefined();
    expect(r.body.reply).toMatch(/Criei a skill/);
    expect(r.body.reply).not.toContain("NAO DEVERIA RESPONDER");
  });
});
