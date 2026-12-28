import { useEffect, useState } from "react";
import type { HookSyncResult } from "../../connectors/types";
import { HOOK_EVENTS, type Gate, type GateMode, type GateTrigger, type Hook, type HookEvent } from "../../shared/types";
import { api, type ConnectorView } from "../api";
import { Badge, Card, Toggle } from "../ui";

const EVENT_LABEL: Record<HookEvent, string> = {
  sessionStart: "Início de sessão",
  postToolUse: "Após ferramenta",
  postToolUseFailure: "Falha de ferramenta",
  preCompact: "Antes de compactar",
  stop: "Fim (stop)",
  handoff: "Handoff",
};
const TRIGGER_LABEL: Record<GateTrigger, string> = {
  parallel_writers: "Escritores paralelos",
  merge_deploy: "Merge / deploy",
  skill_promotion: "Promoção de skill",
  secret_pii: "Segredos / PII",
  custom: "Personalizado",
};

function HarnessPicker({ connectors, value, onChange }: { connectors: ConnectorView[]; value: "all" | string[]; onChange: (v: "all" | string[]) => void }) {
  const toggle = (id: string) => {
    const cur = value === "all" ? [] : value;
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    onChange(next.length ? next : "all");
  };
  return (
    <div className="picker" role="group" aria-label="Harnesses">
      <button type="button" className={"pick" + (value === "all" ? " on" : "")} onClick={() => onChange("all")}>Todos</button>
      {connectors
        .filter((c) => c.enabled || (value !== "all" && value.includes(c.id)))
        .map((c) => (
          <button key={c.id} type="button" className={"pick" + (value !== "all" && value.includes(c.id) ? " on" : "")} onClick={() => toggle(c.id)} title={c.enabled ? c.name : c.name + " (desativado)"}>
            <span className="swatch" style={{ background: c.avatar.body }} /> {c.id}{c.enabled ? "" : " (desativado)"}
          </button>
        ))}
    </div>
  );
}

export function HooksGates({ connectors, notify }: { connectors: ConnectorView[]; notify: (msg: string, error?: boolean) => void }) {
  const [hooks, setHooks] = useState<Hook[]>([]);
  const [gates, setGates] = useState<Gate[]>([]);
  const [hook, setHook] = useState<{ name: string; event: HookEvent; action: string; harnesses: "all" | string[] }>({ name: "", event: "sessionStart", action: "", harnesses: "all" });
  const [gate, setGate] = useState<{ name: string; mode: GateMode; trigger: GateTrigger; description: string }>({ name: "", mode: "block", trigger: "custom", description: "" });
  const [syncTargets, setSyncTargets] = useState<"all" | string[]>("all");
  const [syncDir, setSyncDir] = useState("");
  const [sync, setSync] = useState<{ dir: string; results: HookSyncResult[] } | null>(null);

  const load = async () => {
    const [h, g] = await Promise.all([api.hooks(), api.gates()]);
    setHooks(h);
    setGates(g);
  };
  useEffect(() => {
    load().catch((e: Error) => notify(e.message, true));
  }, []);
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) notify(ok);
      await load();
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  const grouped = HOOK_EVENTS.map((ev) => ({ ev, items: hooks.filter((h) => h.event === ev) })).filter((g) => g.items.length);
  const conn = (id: string) => connectors.find((c) => c.id === id);

  return (
    <div className="grid-2">
      <div className="stack">
        <Card title="Hooks canônicos (ciclo de vida)" icon="🪝">
          {grouped.map(({ ev, items }) => (
            <div key={ev} className="group">
              <h4>{EVENT_LABEL[ev]} <code className="small">{ev}</code></h4>
              <ul className="list">
                {items.map((h) => (
                  <li key={h.id} className={"list-row" + (h.enabled ? "" : " disabled")}>
                    <div className="grow">
                      <strong>{h.name}</strong>
                      <div className="muted small">{h.action}</div>
                      <div className="chips">
                        {h.harnesses === "all" ? (
                          <span className="chip harness">todos os harnesses</span>
                        ) : (
                          h.harnesses.map((id) => (
                            <span key={id} className="chip harness"><span className="swatch" style={{ background: conn(id)?.avatar.body }} /> {id}</span>
                          ))
                        )}
                      </div>
                    </div>
                    <Toggle on={h.enabled} label={"Ativar " + h.name} onChange={() => act(() => api.toggleHook(h.id))} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                await api.createHook(hook);
                setHook({ name: "", event: hook.event, action: "", harnesses: "all" });
              }, "Hook criado");
            }}
          >
            <div className="form-row">
              <input placeholder="Nome do hook" value={hook.name} onChange={(e) => setHook({ ...hook, name: e.target.value })} required />
              <select value={hook.event} onChange={(e) => setHook({ ...hook, event: e.target.value as HookEvent })} aria-label="Evento">
                {HOOK_EVENTS.map((ev) => (
                  <option key={ev} value={ev}>{EVENT_LABEL[ev]}</option>
                ))}
              </select>
            </div>
            <input placeholder="Ação (ex.: rodar testes, registrar aprendizado)" value={hook.action} onChange={(e) => setHook({ ...hook, action: e.target.value })} />
            <HarnessPicker connectors={connectors} value={hook.harnesses} onChange={(v) => setHook({ ...hook, harnesses: v })} />
            <button className="btn" type="submit">+ Criar hook</button>
          </form>
        </Card>

        <Card title="Sincronizar hooks por harness" icon="🔄">
          <p className="muted small">Traduz os hooks canônicos para o formato nativo de cada harness. Quem não tem hook nativo roda pelo <strong>wrapper do Butler</strong> (antes/depois da CLI).</p>
          <div className="form">
            <HarnessPicker connectors={connectors} value={syncTargets} onChange={setSyncTargets} />
            <input placeholder="Pasta do projeto (vazio = pasta de export no segundo cérebro)" value={syncDir} onChange={(e) => setSyncDir(e.target.value)} aria-label="Pasta destino" />
            <button
              className="btn"
              type="button"
              onClick={async () => {
                try {
                  const r = await api.syncHooks({ dir: syncDir || undefined, harnesses: syncTargets === "all" ? undefined : syncTargets });
                  setSync(r);
                  notify("Hooks sincronizados");
                } catch (e) {
                  notify((e as Error).message, true);
                }
              }}
            >
              🔄 Sincronizar hooks
            </button>
          </div>
          {sync && (
            <div className="sync-result">
              <div className="muted small mono">→ {sync.dir}</div>
              {sync.results.map((r) => {
                const native = r.entries.filter((e) => e.mode === "native");
                const wrapper = r.entries.filter((e) => e.mode === "butler-wrapper");
                return (
                  <div key={r.harness} className="sync-row" style={{ borderLeftColor: conn(r.harness)?.avatar.body }}>
                    <div className="row-title">
                      <strong>{conn(r.harness)?.name ?? r.harness}</strong>
                      {native.length > 0 && <Badge tone="green">{native.length} nativo{native.length > 1 ? "s" : ""}</Badge>}
                      {wrapper.length > 0 && <Badge tone="yellow">{wrapper.length} via wrapper</Badge>}
                      {!r.entries.length && <Badge>nenhum hook</Badge>}
                    </div>
                    <div className="chips">
                      {native.map((e) => <span key={e.hookId} className="chip ok">✓ {e.event} → {e.nativeEvent}</span>)}
                      {wrapper.map((e) => <span key={e.hookId} className="chip draft">↻ {e.event} → wrapper</span>)}
                    </div>
                    {r.written.length > 0 && <div className="muted small mono">{r.written.join(" · ")}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      <Card title="Gates" icon="🚧">
        <ul className="list">
          {gates.map((g) => (
            <li key={g.id} className={"list-row" + (g.enabled ? "" : " disabled")}>
              <div className="grow">
                <div className="row-title">
                  <strong>{g.name}</strong>
                  <Badge tone={g.mode === "block" ? "red" : "yellow"}>{g.mode === "block" ? "Bloqueia" : "Avisa"}</Badge>
                </div>
                <div className="muted small">{g.description}</div>
                <div className="chips"><span className="chip">{TRIGGER_LABEL[g.trigger] ?? g.trigger}</span></div>
              </div>
              <Toggle on={g.enabled} label={"Ativar " + g.name} onChange={() => act(() => api.toggleGate(g.id))} />
            </li>
          ))}
        </ul>
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              await api.createGate(gate);
              setGate({ name: "", mode: gate.mode, trigger: "custom", description: "" });
            }, "Gate criado");
          }}
        >
          <div className="form-row">
            <input placeholder="Nome do gate" value={gate.name} onChange={(e) => setGate({ ...gate, name: e.target.value })} required />
            <select value={gate.mode} onChange={(e) => setGate({ ...gate, mode: e.target.value as GateMode })} aria-label="Modo">
              <option value="block">Bloqueia</option>
              <option value="warn">Avisa</option>
            </select>
          </div>
          <div className="form-row">
            <select value={gate.trigger} onChange={(e) => setGate({ ...gate, trigger: e.target.value as GateTrigger })} aria-label="Gatilho">
              {(Object.keys(TRIGGER_LABEL) as GateTrigger[]).map((t) => (
                <option key={t} value={t}>{TRIGGER_LABEL[t]}</option>
              ))}
            </select>
            <input placeholder="Descrição" value={gate.description} onChange={(e) => setGate({ ...gate, description: e.target.value })} />
          </div>
          <button className="btn" type="submit">+ Criar gate</button>
        </form>
      </Card>
    </div>
  );
}
