import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app";
import { loadConfig } from "../src/server/config";
import { buildButlerPrompt, hermesButlerArgs, readOnlyCliAdapter } from "../src/server/butler";
import { createDefaultRegistry, createHermesConnector, hermesLastActiveToIso, hermesSessionsProvider, parseHermesSessionsList, registerOptionalBuiltins } from "../src/connectors";
import { initBrain } from "../src/setup/initBrain";
import type { ButlerChatReply, DiscoveredSession, HarnessDiscoveryReport } from "../src/shared/types";
import request from "./authRequest";

/** Real output of `hermes sessions list --limit 40` (Hermes Agent v0.22.5, Windows), trimmed. */
const HERMES_V0225_LIST = "Title                        Workspace          Last Active   ID\n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\nCriar mecanismo de venda a   Calixto            2026-12-15    local-c154835ed2b46f1cc320f515b778c37bd8f00e5e33d9f1beab655ec6b766acbe\nrotina-d-revisao-semanal ·   Calixto            2026-12-15    local-c02f1281ffe684d79101b22cf34845992bb73f11a64989af2bbeb02201720e5d\nLiberar espaço no disco C    Calixto            2026-11-25    local-4d91ffc29f88f85bc7a61e8a1ff007cbcbfbfd542c0e6db3f2f9915761b304fd\n—                            Calixto            2026-11-25    local-05cd9a98964b9db53aaf30a070157802adf88b2fa582db362c817db02a03f51a\nArquitetura escritório de    Calixto            2026-11-18    local-27b755782ba696a6abc5901a92490bb4dcde7a0e95f180c05c193e6bb1918f8c\n  … more not shown (use --limit 80 to see more)\n";

let root: string;
let fakeHermes: string;
let failingHermes: string;
let slowHermes: string;
let persona: string;

function script(name: string, body: string): string {
  const f = path.join(root, "bin", name);
  writeFileSync(f, "#!/usr/bin/env node\n" + body);
  chmodSync(f, 0o755);
  return f;
}

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "butler-hermes-"));
  mkdirSync(path.join(root, "bin"));
  writeFileSync(path.join(root, "list.txt"), HERMES_V0225_LIST);
  // Fake hermes: "sessions list" prints the real v0.22.5 table; "-z" echoes argv as JSON (one-shot = only the answer on stdout).
  fakeHermes = script(
    "hermes",
    `const a = process.argv.slice(2);
if (a[0] === "sessions" && a[1] === "list") { process.stdout.write(require("fs").readFileSync(${JSON.stringify(path.join(root, "list.txt"))}, "utf8")); process.exit(0); }
if (a[0] === "-z") { process.stdout.write(JSON.stringify({ argv: a, cwd: process.cwd() })); process.exit(0); }
process.exit(3);`,
  );
  failingHermes = script("hermes-fail", 'process.stderr.write("Error: provider nvidia returned 401\\n"); process.exit(2);');
  slowHermes = script("hermes-slow", "setTimeout(() => process.stdout.write('tarde demais'), 5000);");
  persona = path.join(root, "CONTRATO.md");
  writeFileSync(persona, "# Contrato sintético\nConclusão primeiro.\n");
});
afterAll(() => {});

describe("parseHermesSessionsList (Hermes v0.22.5)", () => {
  it("parses real rows: title, workspace, last active and local-* id; skips header, rule and footer", () => {
    const rows = parseHermesSessionsList(HERMES_V0225_LIST);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({ id: "local-c154835ed2b46f1cc320f515b778c37bd8f00e5e33d9f1beab655ec6b766acbe", title: "Criar mecanismo de venda a", workspace: "Calixto", lastActive: "2026-12-15" });
    expect(rows[1]!.title).toBe("rotina-d-revisao-semanal ·");
    expect(rows[2]!.title).toBe("Liberar espaço no disco C");
    // "—" = untitled session
    expect(rows[3]).toEqual({ id: "local-05cd9a98964b9db53aaf30a070157802adf88b2fa582db362c817db02a03f51a", workspace: "Calixto", lastActive: "2026-11-25" });
  });

  it("handles CRLF, ANSI colors, duplicates and garbage without inventing sessions", () => {
    const crlf = HERMES_V0225_LIST.replace(/\n/g, "\r\n");
    expect(parseHermesSessionsList(crlf)).toHaveLength(5);
    const ansi = "\u001b[1mTitle\u001b[0m   Workspace   Last Active   ID\n\u001b[36mTeste A\u001b[0m   ws   2026-12-01   local-aaaa1111\nTeste A   ws   2026-12-01   local-aaaa1111\n";
    expect(parseHermesSessionsList(ansi)).toEqual([{ id: "local-aaaa1111", title: "Teste A", workspace: "ws", lastActive: "2026-12-01" }]);
    expect(parseHermesSessionsList("")).toEqual([]);
    expect(parseHermesSessionsList("No sessions found.\n")).toEqual([]);
    expect(parseHermesSessionsList("x   y   2026-12-01   ../../etc/passwd")).toEqual([]);
  });
});

/** Real v0.22.5 rows with relative "Last Active" and a Butler-owned workspace. */
const HERMES_V0225_RELATIVE = [
  "Title                        Workspace          Last Active   ID",
  "─────────────────────────────────────────────────────────────────",
  "Setup contrato Zeta          hermes-butler      just now      local-ddace98313c30668cb394dc51e606eb850f8134b44e8dbba8d4521dc254ad702",
  "Responda apenas: OK #3       .butler-data       2m ago        local-d9ae03369901571697d4a4bc4e651d22e68a7c486ab94d1a5597463ef81f5432",
  "rotina-d-revisao-semanal ·   Calixto            20m ago       local-809014569520d47bf25cf76b2ad27afb4394571e79f9d54b0b8e8055bf6badae",
  "# Contrato Zeta              .butler-data       3h ago        local-725ae029b1ead72d3c778f95c8a25503f7cec1c5b9d285395482a9d8a1f8683d",
  "Criar mecanismo de venda a   Calixto            2026-12-15    local-c154835ed2b46f1cc320f515b778c37bd8f00e5e33d9f1beab655ec6b766acbe",
].join("\n");

describe("Hermes relative Last Active", () => {
  it("parses relative times and converts them to ISO", () => {
    const rows = parseHermesSessionsList(HERMES_V0225_RELATIVE);
    expect(rows.map((r) => r.lastActive)).toEqual(["just now", "2m ago", "20m ago", "3h ago", "2026-12-15"]);
    expect(rows[3]!.title).toBe("# Contrato Zeta");
    const now = Date.parse("2026-12-28T13:00:00.000Z");
    expect(hermesLastActiveToIso("just now", now)).toBe("2026-12-28T13:00:00.000Z");
    expect(hermesLastActiveToIso("20m ago", now)).toBe("2026-12-28T12:40:00.000Z");
    expect(hermesLastActiveToIso("3h ago", now)).toBe("2026-12-28T10:00:00.000Z");
    expect(hermesLastActiveToIso("2d ago", now)).toBe("2026-12-26T13:00:00.000Z");
    expect(hermesLastActiveToIso("yesterday", now)).toBe("2026-12-27T13:00:00.000Z");
    expect(hermesLastActiveToIso("2026-12-15", now)).toBe("2026-12-15");
    expect(hermesLastActiveToIso("??", now)).toBeUndefined();
  });

  it("hides Butler's own Hermes chats (workspace hermes-butler) from discovery", async () => {
    writeFileSync(path.join(root, "list-rel.txt"), HERMES_V0225_RELATIVE);
    const f = script("hermes-rel", "process.stdout.write(require('fs').readFileSync(" + JSON.stringify(path.join(root, "list-rel.txt")) + ", 'utf8'));");
    const found = await hermesSessionsProvider({ cliCommand: f })({});
    expect(found).toHaveLength(4);
    expect(found.some((s) => s.title?.includes("hermes-butler"))).toBe(false);
    expect(Date.parse(found[0]!.lastActivityAt!)).toBeGreaterThan(Date.now() - 10 * 60e3);
  });
});

describe("Hermes connector + discovery", () => {
  it("is first-class: -z one-shot args, supported discovery and resume template", () => {
    const c = createHermesConnector(true, { cliCommand: fakeHermes });
    expect(c.id).toBe("hermes");
    expect(c.cliCommand).toBe(fakeHermes);
    expect(c.discoverySupport).toEqual({ status: "supported", method: "hermes sessions list", resumeCommandTemplate: "hermes --resume {id}", notes: "Lista sessões oficiais via CLI (hermes sessions list --limit 40)" });
  });

  it("discoverSessions runs `hermes sessions list` without a shell and maps rows to existing/observed sessions", async () => {
    const found = await createHermesConnector(false, { cliCommand: fakeHermes }).discoverSessions!({});
    expect(found).toHaveLength(5);
    expect(found[0]).toMatchObject({
      key: "hermes:local-c154835ed2b46f1cc320f515b778c37bd8f00e5e33d9f1beab655ec6b766acbe",
      harness: "hermes",
      origin: "existing",
      activityState: "observed",
      lastActivityAt: "2026-12-15",
      resumeCommand: "hermes --resume local-c154835ed2b46f1cc320f515b778c37bd8f00e5e33d9f1beab655ec6b766acbe",
      source: "hermes-cli",
    });
    expect(found[0]!.title).toContain("Criar mecanismo de venda a");
    expect(found[0]!.activityLabel).toBe("Última atividade observada: 2026-12-15");
  });

  it("missing hermes -> empty list (never fake sessions); failing hermes -> error reported", async () => {
    expect(await hermesSessionsProvider({ cliCommand: path.join(root, "nao-existe", "hermes.exe") })({})).toEqual([]);
    expect(await hermesSessionsProvider({ cliCommand: "hermes-nao-instalado-" + Date.now() })({})).toEqual([]);
    await expect(hermesSessionsProvider({ cliCommand: failingHermes })({})).rejects.toThrow(/hermes sessions list falhou: .*401/);
    await expect(hermesSessionsProvider({ cliCommand: slowHermes, listTimeoutMs: 300 })({})).rejects.toThrow(/timeout/);
  });

  it("is registered only when configured (keeps zero-code 'hermes' connectors working otherwise)", () => {
    const off = createDefaultRegistry({ simulate: true });
    expect(registerOptionalBuiltins(off, {})).toEqual([]);
    expect(off.get("hermes")).toBeUndefined();
    const on = createDefaultRegistry({ simulate: true });
    expect(registerOptionalBuiltins(on, { harnesses: { hermes: { cliCommand: fakeHermes } } })).toEqual(["hermes"]);
    expect(on.isBuiltin("hermes")).toBe(true);
    const viaButler = createDefaultRegistry({ simulate: true });
    expect(registerOptionalBuiltins(viaButler, { butlerHarness: "hermes" })).toEqual(["hermes"]);
    const disabled = createDefaultRegistry({ simulate: true });
    expect(registerOptionalBuiltins(disabled, { harnesses: { hermes: { enabled: false } } })).toEqual([]);
  });

  it("checkHealth accepts an absolute cliCommand (Windows hermes.exe path)", async () => {
    expect(await createHermesConnector(false, { cliCommand: fakeHermes }).checkHealth()).toMatchObject({ ok: true, mode: "cli" });
    expect(await createHermesConnector(false, { cliCommand: path.join(root, "nada", "hermes.exe") }).checkHealth()).toMatchObject({ mode: "simulated" });
  });

  it("config: harnesses.hermes.cliCommand is read from butler-office.config.yaml", () => {
    const dir = mkdtempSync(path.join(root, "cfg-"));
    writeFileSync(path.join(dir, "butler-office.config.yaml"), "mode: real\nbutler:\n  harness: hermes\n  allowHarnessCall: true\nharnesses:\n  hermes:\n    cliCommand: " + fakeHermes + "\n    timeoutMs: 90000\n    toolsets: session_search\n    provider: nvidia\n    model: nvidia/nemotron-3-super-120b-a12b\n");
    const cfg = loadConfig(dir);
    expect(cfg.harnesses.hermes).toEqual({ cliCommand: fakeHermes, timeoutMs: 90000, toolsets: "session_search", provider: "nvidia", model: "nvidia/nemotron-3-super-120b-a12b" });
    expect(cfg.butler).toMatchObject({ harness: "hermes", allowHarnessCall: true });
  });
});

async function hermesApp(cli: string, extra: { timeoutMs?: number; allow?: boolean } = {}) {
  const data = mkdtempSync(path.join(root, "data-"));
  await initBrain(data, { projects: [], setupOnly: true });
  return createApp({
    brainDir: data,
    mode: "real",
    vaultDir: null,
    dataDir: data,
    simulate: true,
    pipeAutoRun: false,
    discovery: { claude: { dir: path.join(root, "sem-claude") }, codex: { dir: path.join(root, "sem-codex") } },
    harnesses: { hermes: { cliCommand: cli, ...(extra.timeoutMs ? { timeoutMs: extra.timeoutMs } : {}) } },
    butler: { personaFile: persona, harness: "hermes", allowHarnessCall: extra.allow ?? true },
  });
}

describe("API + Butler with Hermes", () => {
  it("/api/sessions/discovered and the discovery report show real Hermes sessions", async () => {
    const { app } = await hermesApp(fakeHermes);
    const body = (await request(app).get("/api/sessions/discovered").expect(200)).body as { sessions: DiscoveredSession[]; reports: HarnessDiscoveryReport[] };
    const hermes = body.sessions.filter((s) => s.harness === "hermes");
    expect(hermes).toHaveLength(5);
    expect(hermes.every((s) => s.origin === "existing" && s.activityState === "observed")).toBe(true);
    const report = body.reports.find((r) => r.harness === "hermes")!;
    expect(report).toMatchObject({ support: { status: "supported", method: "hermes sessions list" }, sessionsFound: 5 });
  });

  it("Butler adapter (mocked binary): -z prompt with persona + facts, --ignore-rules, read-only toolset", async () => {
    const { app } = await hermesApp(fakeHermes);
    const r = (await request(app).post("/api/butler/chat").send({ message: "Onde paramos e qual sessão eu retomo?" }).expect(200)).body as ButlerChatReply;
    expect(r.harness).toMatchObject({ id: "hermes", called: true });
    expect(r.executed).toEqual([]);
    const echoed = JSON.parse(r.harness.reply!) as { argv: string[]; cwd: string };
    expect(path.basename(echoed.cwd)).toBe("hermes-butler");
    expect(echoed.argv[0]).toBe("-z");
    expect(echoed.argv.slice(2)).toEqual(["--ignore-rules", "-t", "session_search", "--reasoning", "none"]);
    expect(echoed.argv[1]).toContain("Contrato sintético");
    expect(echoed.argv[1]).toContain("Fatos observados:");
    expect(echoed.argv[1]).toContain("Pergunta: Onde paramos e qual sessão eu retomo?");
    const status = (await request(app).get("/api/butler/status").expect(200)).body as { persona: { loaded: boolean }; harness: { id: string; allowHarnessCall: boolean } };
    expect(status).toMatchObject({ persona: { loaded: true }, harness: { id: "hermes", allowHarnessCall: true } });
  });

  it("falls back cleanly to the observed-facts answer when Hermes errors or times out", async () => {
    const fail = await hermesApp(failingHermes);
    const a = (await request(fail.app).post("/api/butler/chat").send({ message: "Onde paramos?" }).expect(200)).body as ButlerChatReply;
    expect(a.harness.called).toBe(false);
    expect(a.harness.reason).toMatch(/falha no harness: hermes: .*401/);
    expect(a.text).toContain("Fatos observados");
    const slow = await hermesApp(slowHermes, { timeoutMs: 300 });
    const b = (await request(slow.app).post("/api/butler/chat").send({ message: "Onde paramos?" }).expect(200)).body as ButlerChatReply;
    expect(b.harness.reason).toMatch(/timeout/);
    const missing = await hermesApp(path.join(root, "nada", "hermes.exe"));
    const c = (await request(missing.app).post("/api/butler/chat").send({ message: "Oi" }).expect(200)).body as ButlerChatReply;
    expect(c.harness.reason).toMatch(/hermes não encontrado/);
  });

  it("does not call Hermes when allowHarnessCall is false", async () => {
    const { app } = await hermesApp(fakeHermes, { allow: false });
    const r = (await request(app).post("/api/butler/chat").send({ message: "Oi" }).expect(200)).body as ButlerChatReply;
    expect(r.harness).toMatchObject({ id: "hermes", called: false });
  });

  it("prompt helpers keep Windows argv limits and never drop the question", () => {
    const p = buildButlerPrompt({ persona: "x".repeat(50_000), facts: [{ kind: "gap", label: "fato" }], question: "Pergunta final?" }, 24_000);
    expect(p.length).toBeLessThanOrEqual(24_000);
    expect(p).toContain("Pergunta final?");
    expect(hermesButlerArgs("oi", "rm -rf /")).toEqual(["-z", "oi", "--ignore-rules", "-t", "session_search", "--reasoning", "none"]);
    expect(hermesButlerArgs("oi", undefined, { provider: "nvidia", model: "nvidia/nemotron-3-super-120b-a12b" })).toEqual(["-z", "oi", "--ignore-rules", "-t", "session_search", "--reasoning", "none", "--ignore-user-config", "--provider", "nvidia", "-m", "nvidia/nemotron-3-super-120b-a12b"]);
    expect(hermesButlerArgs("oi", undefined, { provider: "nv; rm", model: "a b" })).toEqual(["-z", "oi", "--ignore-rules", "-t", "session_search", "--reasoning", "none"]);
    expect(readOnlyCliAdapter("opencode", root)).toBeUndefined();
    expect(readOnlyCliAdapter("hermes", root)?.id).toBe("hermes");
  });
});
