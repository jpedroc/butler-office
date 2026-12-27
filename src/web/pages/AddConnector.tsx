import { useState } from "react";
import { CONNECTOR_PRESETS } from "../../shared/connectorPresets";
import { api, type ConnectorView } from "../api";

interface Props {
  connectors: ConnectorView[];
  refresh: () => void;
  notify: (msg: string, error?: boolean) => void;
}

const list = (s: string) => s.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);

/** "+ Adicionar conector (sem código)": a CLI harness from a tiny form or a 1-click preset. */
export function AddConnector({ connectors, refresh, notify }: Props) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [cli, setCli] = useState("");
  const [args, setArgs] = useState("{{prompt}}");
  const [caps, setCaps] = useState("code_edit, docs");
  const [exclusive, setExclusive] = useState("");
  const [color, setColor] = useState("#22c55e");
  const [badge, setBadge] = useState("");
  const has = (id: string) => connectors.some((c) => c.id === id);

  const register = async (body: Record<string, unknown>, label: string) => {
    try {
      await api.addConnector(body);
      notify("🔌 " + label + " plugado — já está no escritório e no + Sessão");
      refresh();
      return true;
    } catch (e) {
      notify((e as Error).message, true);
      return false;
    }
  };

  return (
    <div className="add-connector">
      <div className="add-connector-head">
        <button className="btn ghost" type="button" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "− Fechar" : "+ Adicionar conector (sem código)"}
        </button>
        <span className="muted small">Presets 1-clique:</span>
        {CONNECTOR_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className="btn preset"
            disabled={has(p.id)}
            title={has(p.id) ? "Já plugado" : "$ " + p.cliCommand + " " + (p.argsTemplate ?? []).join(" ")}
            onClick={() => register({ preset: p.id }, p.name)}
          >
            <span className="swatch-dot" style={{ background: p.color }} />⚡ {p.name}
            {has(p.id) ? " ✓" : ""}
          </button>
        ))}
      </div>
      {open && (
        <form
          className="form connector-form"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await register(
              {
                name,
                cliCommand: cli,
                argsTemplate: args.trim() ? args.trim().split(/\s+/) : undefined,
                capabilities: list(caps),
                exclusiveCapabilities: list(exclusive),
                color,
                badge: badge || undefined,
              },
              name,
            );
            if (ok) {
              setName("");
              setCli("");
              setBadge("");
              setOpen(false);
            }
          }}
        >
          <input placeholder="Nome (ex.: OpenCode)" value={name} onChange={(e) => setName(e.target.value)} required />
          <input placeholder="Comando CLI (ex.: opencode)" value={cli} onChange={(e) => setCli(e.target.value)} required />
          <input placeholder="Capacidades (code_edit, tests, docs)" value={caps} onChange={(e) => setCaps(e.target.value)} />
          <input placeholder="Exclusivas (opcional)" value={exclusive} onChange={(e) => setExclusive(e.target.value)} />
          <input placeholder="Args — use {{prompt}}" value={args} onChange={(e) => setArgs(e.target.value)} title="Cada palavra vira um argumento; {{prompt}} é substituído pela tarefa" />
          <div className="form-row">
            <label className="muted small color-pick">
              Cor <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Cor do uniforme" />
            </label>
            <input className="badge-input" placeholder="Badge (ex.: OC)" maxLength={2} value={badge} onChange={(e) => setBadge(e.target.value.toUpperCase())} />
            <button className="btn" type="submit">Plugar conector</button>
          </div>
          <p className="muted small">Sem código: health check do CLI, simulação, hooks via wrapper Butler, roteamento, salas, + Sessão e handoff vêm de graça. Fica salvo em <code>06-Setup/connectors/</code>.</p>
        </form>
      )}
    </div>
  );
}
