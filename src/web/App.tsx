import { useCallback, useEffect, useState } from "react";
import type { PipeRun, Project } from "../shared/types";
import { api, type ConnectorView } from "./api";
import { Escritorio } from "./pages/Escritorio";
import { Projetos } from "./pages/Projetos";
import { AgentesSkills } from "./pages/AgentesSkills";
import { HooksGates } from "./pages/HooksGates";
import { Pipes } from "./pages/Pipes";

const TABS = [
  { id: "escritorio", label: "Escritório", icon: "🏢" },
  { id: "pipes", label: "Pipes", icon: "🛤️" },
  { id: "projetos", label: "Projetos & Conectores", icon: "🔌" },
  { id: "agentes", label: "Agentes & Skills", icon: "🤖" },
  { id: "hooks", label: "Hooks & Gates", icon: "🚧" },
] as const;
type TabId = (typeof TABS)[number]["id"];

const initialTab = (): TabId => {
  const h = window.location.hash.replace("#", "");
  return (TABS.find((t) => t.id === h)?.id ?? "escritorio") as TabId;
};

export function App() {
  const [tab, setTab] = useState<TabId>(initialTab);
  const [projects, setProjects] = useState<Project[]>([]);
  const [connectors, setConnectors] = useState<ConnectorView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [pipeRuns, setPipeRuns] = useState<PipeRun[]>([]);
  const [selectedRun, setSelectedRun] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [p, c, r] = await Promise.all([api.projects(), api.connectors(), api.pipeRuns()]);
      setProjects(p);
      setConnectors(c);
      setPipeRuns(r);
      setLoaded(true);
    } catch {
      /* server restarting — try again on next tick */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 2500);
    return () => clearInterval(id);
  }, [refresh]);

  useEffect(() => {
    window.location.hash = tab;
  }, [tab]);

  const notify = useCallback((msg: string, error?: boolean) => {
    setToast({ msg, error });
    setTimeout(() => setToast(null), 2600);
  }, []);

  const activeCount = projects.reduce((n, p) => n + p.sessions.filter((s) => s.status === "running" || s.status === "waiting").length, 0);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">🎩</span>
          <div>
            <h1>Butler Office</h1>
            <span className="subtitle">Escritório do Mordomo · {activeCount} agentes trabalhando</span>
          </div>
        </div>
        <nav className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={"tab" + (tab === t.id ? " active" : "")} onClick={() => setTab(t.id)}>
              <span>{t.icon}</span> {t.label}
            </button>
          ))}
        </nav>
      </header>
      <main className="content">
        {!loaded ? (
          <div className="loading">Carregando escritório…</div>
        ) : tab === "escritorio" ? (
          <Escritorio
            projects={projects}
            connectors={connectors}
            pipeRuns={pipeRuns}
            onOpenPipe={(id) => {
              setSelectedRun(id);
              setTab("pipes");
            }}
            refresh={() => void refresh()}
            notify={notify}
          />
        ) : tab === "pipes" ? (
          <Pipes projects={projects} connectors={connectors} runs={pipeRuns} selectedRunId={selectedRun} onSelectRun={setSelectedRun} refresh={() => void refresh()} notify={notify} />
        ) : tab === "projetos" ? (
          <Projetos projects={projects} connectors={connectors} refresh={() => void refresh()} notify={notify} />
        ) : tab === "agentes" ? (
          <AgentesSkills connectors={connectors} notify={notify} />
        ) : (
          <HooksGates connectors={connectors} notify={notify} />
        )}
      </main>
      {toast && <div className={"toast" + (toast.error ? " error" : "")}>{toast.msg}</div>}
    </div>
  );
}
