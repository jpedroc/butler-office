import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import supertest from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server/app";
import { parseHermesExportJsonl } from "../src/connectors/hermes";
import { decodeCliOutput } from "../src/connectors/base";
import { stripWrapperHookLines } from "../src/server/bus";
import { initBrain } from "../src/setup/initBrain";
import request from "./authRequest";

async function makeRealApp(extra: Parameters<typeof createApp>[0] extends infer O ? Partial<O> : never = {}) {
  const data = mkdtempSync(path.join(os.tmpdir(), "butler-hist-"));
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
      adapter: { id: "hermes", ask: async ({ question }) => "Resposta de teste para: " + question },
    },
    ...extra,
  });
}

describe("Read-only session history (Butler + existing Hermes)", () => {
  it("persists structured messages for Butler sessions and serves them via both history endpoints", async () => {
    const { app } = await makeRealApp();
    const chat = await request(app).post("/api/chat").send({ projectId: "", message: "explica strategy" }).expect(200);
    const sid = chat.body.session.id as string;

    const h1 = await request(app).get("/api/sessions/" + sid + "/history").expect(200);
    expect(h1.body).toMatchObject({ id: sid, harness: "hermes", origin: "butler", source: "butler-messages" });
    expect(h1.body.messages).toHaveLength(2);
    expect(h1.body.messages[0]).toMatchObject({ role: "user", text: "explica strategy" });
    expect(h1.body.messages[1].role).toBe("assistant");
    expect(h1.body.messages[1].text).toContain("Resposta de teste para: explica strategy");

    const h2 = await request(app).get("/api/history/butler/hermes/" + sid).expect(200);
    expect(h2.body.messages).toEqual(h1.body.messages);
  });

  it("reconstructs history from log for legacy Butler sessions without messages[]", async () => {
    const { app, bus } = await makeRealApp();
    const p = await bus.projects.create({ name: "Legado" });
    await bus.projects.mutate(p.id, () => ({
      status: "active",
      sessions: [
        {
          id: "old12345",
          projectId: p.id,
          harness: "hermes",
          focus: "Conversa",
          task: "qual a data de hoje?",
          capabilities: [],
          branch: "(sessão normal)",
          worktree: "(sem worktree)",
          isolated: false,
          status: "done",
          desk: 0,
          startedAt: "2026-12-28T13:00:00.000Z",
          finishedAt: "2026-12-28T13:00:20.000Z",
          log: ["💬 Mordomo → Hermes (conversa somente leitura)", "✅ Hoje é 28/12/2026."],
        },
      ],
    }));

    const res = await request(app).get("/api/sessions/old12345/history").expect(200);
    expect(res.body.source).toBe("butler-log");
    expect(res.body.messages).toEqual([
      { role: "user", text: "qual a data de hoje?", at: "2026-12-28T13:00:00.000Z" },
      { role: "assistant", text: "Hoje é 28/12/2026.", at: "2026-12-28T13:00:20.000Z" },
    ]);
  });

  it("parses Hermes JSONL export, skips system prompts, and redacts secret patterns", () => {
    const jsonl = JSON.stringify({
      id: "local-abc12345",
      title: "Conversa real",
      started_at: 1798464604.2,
      last_activity_at: 1798464660.5,
      system_prompt: "SEGREDO DO SYSTEM PROMPT",
      messages: [
        { role: "system", content: "ignorar" },
        { role: "user", content: "Oi Hermes", timestamp: 1798464605 },
        { role: "assistant", content: "Chave nvapi-1234567890abcdef1234567890 e ok", timestamp: 1798464610 },
      ],
    });
    const hist = parseHermesExportJsonl(jsonl, "local-abc12345")!;
    expect(hist).toMatchObject({ id: "local-abc12345", harness: "hermes", origin: "existing", title: "Conversa real" });
    expect(hist.messages).toHaveLength(2);
    expect(hist.messages[0]).toMatchObject({ role: "user", text: "Oi Hermes" });
    expect(hist.messages[1]!.text).toContain("[REDACTED]");
    expect(hist.messages[1]!.text).not.toContain("nvapi-1234567890");
  });

  it("reads existing Hermes history via mocked CLI and rejects invalid IDs / unsupported harnesses honestly", async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "butler-fake-hermes-"));
    const cli = path.join(tmp, "fake-hermes.sh");
    writeFileSync(
      cli,
      [
        "#!/usr/bin/env sh",
        "printf '%s\\n' '{\"id\":\"local-abcdef1234\",\"title\":\"Sessao Hermes\",\"started_at\":1798464604,\"messages\":[{\"role\":\"user\",\"content\":\"oi\"},{\"role\":\"assistant\",\"content\":\"ola!\"}]}'",
      ].join("\n") + "\n",
    );
    chmodSync(cli, 0o755);

    const { app } = await makeRealApp({ harnesses: { hermes: { cliCommand: cli } } });
    const ok = await request(app).get("/api/history/existing/hermes/local-abcdef1234").expect(200);
    expect(ok.body).toMatchObject({ id: "local-abcdef1234", harness: "hermes", origin: "existing", title: "Sessao Hermes" });
    expect(ok.body.messages.map((m: { role: string; text: string }) => m.role + ":" + m.text)).toEqual(["user:oi", "assistant:ola!"]);

    // Invalid IDs rejected with 400
    await request(app).get("/api/history/existing/hermes/..bad").expect(400);
    await request(app).get("/api/history/existing/hermes/--delete").expect(400);
    await request(app).get("/api/sessions/bad..id/history").expect(400);

    // Unsupported harness returns honest note
    const unsup = await request(app).get("/api/history/existing/cursor/cur-12345").expect(200);
    expect(unsup.body.messages).toEqual([]);
    expect(unsup.body.note).toMatch(/ainda não disponível/i);
  });

  it("requires authentication on history endpoints", async () => {
    const { app } = await makeRealApp();
    await supertest(app).get("/api/sessions/abc12345/history").expect(401);
    await supertest(app).get("/api/history/existing/hermes/local-abcdef1234").expect(401);
  });

  it("excludes wrapper hook lines from Ver histórico messages while keeping them in the session log", async () => {
    const hookStart = '[hermes] 🪝 wrapper sessionStart: Carregar contexto ✓ — "[butler] Carregar contexto" # butler-office:session-start';
    const hookStop = "[hermes] 🪝 wrapper stop: Nota do projeto desatualizada? ✓ — aviso # butler-office:stop-stale-note";
    const answer = "## Conclusão\nRoadmap priorizado.";
    expect(stripWrapperHookLines([hookStart, answer, "🪝 stop: Nota", hookStop].join("\n"))).toBe(answer);

    const { app, bus } = await makeRealApp();
    const project = await bus.projects.create({ name: "Histórico hooks" });
    const delegated = await bus.delegate({ projectId: project.id, prompt: "roadmap curto", harness: "hermes" });
    await delegated.done;
    const proj = await bus.projects.get(project.id);
    const stored = proj.sessions.find((x) => x.id === delegated.session.id)!;
    stored.log = [...stored.log, hookStart, hookStop];
    stored.messages = [
      { role: "user", text: "roadmap curto", at: stored.startedAt },
      { role: "assistant", text: [hookStart, answer, hookStop].join("\n"), at: stored.finishedAt ?? stored.startedAt },
    ];
    await bus.projects.update(project.id, proj.version, () => ({ sessions: proj.sessions }));

    const hist = await request(app).get("/api/history/butler/hermes/" + stored.id).expect(200);
    const assistant = hist.body.messages.filter((m: { role: string }) => m.role === "assistant").map((m: { text: string }) => m.text).join("\n");
    expect(assistant).toContain("Roadmap priorizado.");
    expect(assistant).not.toMatch(/wrapper/);
    expect(assistant).not.toContain("🪝");
    const after = (await bus.projects.get(project.id)).sessions.find((x) => x.id === stored.id)!;
    expect(after.log.join("\n")).toContain("wrapper sessionStart");
    expect(after.log.join("\n")).toContain("wrapper stop");
  });

  it("decodes Windows-1252 CLI output that is not valid UTF-8", () => {
    const cp1252 = Buffer.from([0x6e, 0xe3, 0x6f]); // não
    expect(decodeCliOutput(cp1252)).toBe("não");
    expect(decodeCliOutput(Buffer.from("não", "utf8"))).toBe("não");
  });
});
