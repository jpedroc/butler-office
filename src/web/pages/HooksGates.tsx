import { useEffect, useState } from "react";
import { HOOK_EVENTS, type Gate, type GateMode, type GateTrigger, type Hook, type HookEvent } from "../../shared/types";
import { api } from "../api";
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

export function HooksGates({ notify }: { notify: (msg: string, error?: boolean) => void }) {
  const [hooks, setHooks] = useState<Hook[]>([]);
  const [gates, setGates] = useState<Gate[]>([]);
  const [hook, setHook] = useState<{ name: string; event: HookEvent; action: string }>({ name: "", event: "sessionStart", action: "" });
  const [gate, setGate] = useState<{ name: string; mode: GateMode; trigger: GateTrigger; description: string }>({ name: "", mode: "block", trigger: "custom", description: "" });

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

  return (
    <div className="grid-2">
      <Card title="Hooks (ciclo de vida)" icon="🪝">
        {grouped.map(({ ev, items }) => (
          <div key={ev} className="group">
            <h4>{EVENT_LABEL[ev]} <code className="small">{ev}</code></h4>
            <ul className="list">
              {items.map((h) => (
                <li key={h.id} className={"list-row" + (h.enabled ? "" : " disabled")}>
                  <div className="grow">
                    <strong>{h.name}</strong>
                    <div className="muted small">{h.action}</div>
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
              setHook({ name: "", event: hook.event, action: "" });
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
          <button className="btn" type="submit">+ Criar hook</button>
        </form>
      </Card>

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
