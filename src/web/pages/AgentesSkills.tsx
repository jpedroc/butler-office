import { useEffect, useState } from "react";
import type { Agent, Skill, SkillStatus } from "../../shared/types";
import { api, type ConnectorView } from "../api";
import { Badge, Card, Toggle } from "../ui";
import { resolveHarnessSelection } from "../connectorChoices";

interface Props {
  connectors: ConnectorView[];
  notify: (msg: string, error?: boolean) => void;
}

const FILTERS: { id: "all" | SkillStatus; label: string }[] = [
  { id: "all", label: "Todas" },
  { id: "draft", label: "Rascunhos" },
  { id: "active", label: "Ativas" },
  { id: "archived", label: "Arquivadas" },
];
const SKILL_TONE: Record<SkillStatus, "yellow" | "green" | "neutral"> = { draft: "yellow", active: "green", archived: "neutral" };
const SKILL_LABEL: Record<SkillStatus, string> = { draft: "rascunho", active: "ativa", archived: "arquivada" };

export function AgentesSkills({ connectors, notify }: Props) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [filter, setFilter] = useState<"all" | SkillStatus>("all");
  const [agent, setAgent] = useState({ name: "", role: "", harness: "", capabilities: "" });
  const [skill, setSkill] = useState({ name: "", description: "" });

  const load = async () => {
    const [a, s] = await Promise.all([api.agents(), api.skills()]);
    setAgents(a);
    setSkills(s);
  };
  useEffect(() => {
    load().catch((e: Error) => notify(e.message, true));
  }, []);

  // Default harness = first enabled connector; re-pick if the selected one gets disabled.
  useEffect(() => {
    setAgent((a) => {
      const next = resolveHarnessSelection(a.harness, connectors);
      return next === a.harness ? a : { ...a, harness: next };
    });
  }, [connectors]);
  const enabled = connectors.filter((c) => c.enabled);
  const agentHarness = resolveHarnessSelection(agent.harness, connectors);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) notify(ok);
      await load();
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  const shown = skills.filter((s) => filter === "all" || s.status === filter);
  const drafts = skills.filter((s) => s.status === "draft").length;

  return (
    <div className="grid-2">
      <Card title="Agentes" icon="🤖">
        <ul className="list">
          {agents.map((a) => {
            const c = connectors.find((x) => x.id === a.harness);
            return (
              <li key={a.id} className={"list-row" + (a.enabled ? "" : " disabled")}>
                <span className="avatar-dot big" style={{ background: c?.avatar.body ?? "#888" }}>{c?.avatar.glyph ?? "🤖"}</span>
                <div className="grow">
                  <div className="row-title">
                    <strong>{a.name}</strong>
                    <span className="muted small">{a.role}</span>
                  </div>
                  <div className="muted small">{a.description}</div>
                  <div className="chips">
                    <span className="chip harness">{a.harness}</span>
                    {a.capabilities.map((cap) => (
                      <span key={cap} className="chip">{cap}</span>
                    ))}
                  </div>
                </div>
                <Toggle on={a.enabled} label={"Ativar " + a.name} onChange={() => act(() => api.toggleAgent(a.id))} />
              </li>
            );
          })}
        </ul>
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              await api.createAgent({
                name: agent.name,
                role: agent.role,
                harness: agentHarness,
                capabilities: agent.capabilities.split(",").map((x) => x.trim()).filter(Boolean),
              });
              setAgent({ name: "", role: "", harness: agentHarness, capabilities: "" });
            }, "Agente criado");
          }}
        >
          <div className="form-row">
            <input placeholder="Nome do agente" value={agent.name} onChange={(e) => setAgent({ ...agent, name: e.target.value })} required />
            <input placeholder="Papel" value={agent.role} onChange={(e) => setAgent({ ...agent, role: e.target.value })} />
          </div>
          <div className="form-row">
            <select value={agentHarness} onChange={(e) => setAgent({ ...agent, harness: e.target.value })} aria-label="Harness" disabled={!enabled.length}>
              {!enabled.length && <option value="">Nenhum conector ativo</option>}
              {enabled.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <input placeholder="Capacidades (vírgula)" value={agent.capabilities} onChange={(e) => setAgent({ ...agent, capabilities: e.target.value })} />
          </div>
          <button className="btn" type="submit">+ Criar agente</button>
        </form>
      </Card>

      <Card title="Skills" icon="📜" actions={drafts ? <Badge tone="yellow">{drafts} para revisar</Badge> : undefined}>
        <div className="filters">
          {FILTERS.map((f) => (
            <button key={f.id} className={"filter" + (filter === f.id ? " active" : "")} onClick={() => setFilter(f.id)}>
              {f.label} <span className="count">{f.id === "all" ? skills.length : skills.filter((s) => s.status === f.id).length}</span>
            </button>
          ))}
        </div>
        <ul className="list">
          {shown.map((s) => (
            <li key={s.id} className="list-row">
              <div className="grow">
                <div className="row-title">
                  <strong>{s.name}</strong>
                  <Badge tone={SKILL_TONE[s.status]}>{SKILL_LABEL[s.status]}</Badge>
                </div>
                <div className="muted small">{s.description || "—"}</div>
              </div>
              <div className="row-right">
                {s.status !== "active" && <button className="btn small green" onClick={() => act(() => api.skillAction(s.id, "approve"), "Skill aprovada ✅")}>Aprovar</button>}
                {s.status !== "archived" && <button className="btn small ghost" onClick={() => act(() => api.skillAction(s.id, "archive"), "Skill arquivada")}>Arquivar</button>}
                {s.status === "archived" && <button className="btn small ghost" onClick={() => act(() => api.skillAction(s.id, "restore"), "Voltou para rascunho")}>Restaurar</button>}
              </div>
            </li>
          ))}
          {!shown.length && <li className="empty">Nada por aqui.</li>}
        </ul>
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              await api.createSkill(skill);
              setSkill({ name: "", description: "" });
            }, "Skill criada como rascunho");
          }}
        >
          <div className="form-row">
            <input placeholder="Nome da skill" value={skill.name} onChange={(e) => setSkill({ ...skill, name: e.target.value })} required />
            <input placeholder="Quando usar" value={skill.description} onChange={(e) => setSkill({ ...skill, description: e.target.value })} />
          </div>
          <button className="btn" type="submit">+ Nova skill (nasce como rascunho)</button>
        </form>
      </Card>
    </div>
  );
}
