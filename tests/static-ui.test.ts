import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ConnectorView } from "../src/web/api";
import type { Project } from "../src/shared/types";
import { Escritorio } from "../src/web/pages/Escritorio";
import { AgentesSkills } from "../src/web/pages/AgentesSkills";
import { focusPresets, pipeChatExample, resolveHarnessSelection } from "../src/web/connectorChoices";

const avatar = (body: string) => ({ body, hair: "#333", accent: "#fff", glyph: "x" });

function conn(id: string, name: string, enabled: boolean, extra: Partial<ConnectorView> = {}): ConnectorView {
  return {
    id,
    name,
    cliCommand: id,
    capabilities: ["code_edit"],
    exclusiveCapabilities: [],
    avatar: avatar("#123456"),
    enabled,
    nativeHookEvents: [],
    health: { ok: true, mode: "cli", detail: "ok" },
    ...extra,
  };
}

const connectors: ConnectorView[] = [
  conn("nitro", "Nitro", false, { exclusiveCapabilities: ["mobile_emulator"], capabilities: ["mobile_emulator"] }),
  conn("codex", "Codex", false),
  conn("hermes", "Hermes", true),
  conn("cursor", "Cursor", true),
];

const project: Project = {
  id: "evoluaform",
  name: "Evoluaform",
  description: "",
  status: "active",
  version: 1,
  sessions: [],
  updatedAt: new Date().toISOString(),
};

function renderOffice(list: ConnectorView[]) {
  return renderToStaticMarkup(
    React.createElement(Escritorio, {
      projects: [project],
      connectors: list,
      pipeRuns: [],
      onOpenPipe: () => undefined,
      conflicts: [],
      onOpenDiff: () => undefined,
      focusRoom: null,
      refresh: () => undefined,
      notify: () => undefined,
    }),
  );
}

function webSources(): { file: string; text: string }[] {
  const root = path.resolve(__dirname, "../src/web");
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx|ts)$/.test(e.name)) out.push({ file: path.relative(root, p), text: readFileSync(p, "utf8") });
    }
  };
  walk(root);
  return out;
}

describe("UI sem elementos estáticos de conector", () => {
  it("Escritório não mostra o botão Delegar p/ Nitro e o + Sessão já nasce num conector ativo", () => {
    const html = renderOffice(connectors);
    expect(html).not.toMatch(/Delegar p\/ Nitro/i);
    expect(html).not.toContain("mobile_emulator");
    expect(html).not.toContain("btn nitro");
    const select = html.match(/<select[^>]*aria-label="Harness"[^>]*>([\s\S]*?)<\/select>/);
    expect(select).not.toBeNull();
    expect(select![1]).toMatch(/<option value="hermes" selected="">/);
    expect(select![1]).toContain("Hermes");
    expect(select![1]).toContain("Cursor");
    expect(select![1]).not.toContain("Nitro");
    expect(select![1]).not.toContain("Codex");
    expect(html).not.toContain('value="Emulador"');
  });

  it("Escritório sem nenhum conector ativo não escolhe harness nenhum", () => {
    const html = renderOffice(connectors.map((c) => ({ ...c, enabled: false })));
    expect(html).toContain("Nenhum conector ativo");
    expect(html).not.toMatch(/value="nitro"/);
  });

  it("Agentes & Skills não usa codex como padrão e só lista conectores ativos", () => {
    const html = renderToStaticMarkup(React.createElement(AgentesSkills, { connectors, notify: () => undefined }));
    const select = html.match(/<select[^>]*aria-label="Harness"[^>]*>([\s\S]*?)<\/select>/);
    expect(select).not.toBeNull();
    expect(select![0]).toMatch(/value="hermes"/);
    expect(select![1]).not.toContain("Codex");
    expect(select![1]).not.toContain("Nitro");
  });

  it("nenhum fonte do frontend fixa nitro/codex como padrão ou botão", () => {
    for (const { file, text } of webSources()) {
      if (file.startsWith("office/sprites")) continue; // variações visuais de desenho por id, não controles
      expect(text, file).not.toMatch(/harness:\s*"(nitro|codex|claude|copilot)"/);
      expect(text, file).not.toMatch(/Delegar p\/ Nitro/);
      expect(text, file).not.toMatch(/mobile_emulator/);
      expect(text, file).not.toMatch(/kind === "nitro"/);
    }
  });

  it("helpers escolhem o primeiro conector ativo e só sugerem Emulador se algum ativo declarar emulador", () => {
    expect(resolveHarnessSelection("", connectors)).toBe("hermes");
    expect(resolveHarnessSelection("nitro", connectors)).toBe("hermes");
    expect(resolveHarnessSelection("cursor", connectors)).toBe("cursor");
    expect(resolveHarnessSelection("cursor", connectors.map((c) => ({ ...c, enabled: false })))).toBe("");
    expect(focusPresets(connectors)).not.toContain("Emulador");
    expect(focusPresets(connectors.map((c) => (c.id === "nitro" ? { ...c, enabled: true } : c)))).toContain("Emulador");
    const example = pipeChatExample(connectors);
    expect(example).toContain("@hermes");
    expect(example).not.toMatch(/codex|claude|copilot|nitro/);
  });
});
