import { useCallback, useEffect, useState } from "react";
import type { InboxItem, PipeRun, Project, UsageMetrics } from "../shared/types";
import { InboxDrawer } from "./components/InboxDrawer";
import { DiffViewer } from "./components/DiffViewer";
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
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [metrics, setMetrics] = useState<UsageMetrics | null>(null);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [diffFor, setDiffFor] = useState<{ sessionId: string; file?: string } | null>(null);
  const [roomFocus, setRoomFocus] = useState<{ id: string; n: number } | null>(null);
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [p, c, r, ib, m] = await Promise.all([api.projects(), api.connectors(), api.pipeRuns(), api.inbox(), api.metrics()]);
      setProjects(p);
      setConnectors(c);
      setPipeRuns(r);
      setInbox(ib.items);
      setMetrics(m);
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

  const closeDiff = useCallback(() => setDiffFor(null), []);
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
        <button
          className={"attention-btn" + (inbox.length ? " hot" : "")}
          onClick={() => setInboxOpen(true)}
          aria-label={"Atenção: " + inbox.length + " itens esperando você"}
        >
          🔔 Atenção ({inbox.length})
        </button>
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
            conflicts={inbox.filter((i) => i.kind === "conflict")}
            onOpenDiff={(sessionId) => setDiffFor({ sessionId })}
            focusRoom={roomFocus}
            onOpenPipe={(id) => {
              setSelectedRun(id);
              setTab("pipes");
            }}
            refresh={() => void refresh()}
            notify={notify}
          />
        ) : tab === "pipes" ? (
          <Pipes projects={projects} connectors={connectors} metrics={metrics} runs={pipeRuns} selectedRunId={selectedRun} onSelectRun={setSelectedRun} refresh={() => void refresh()} notify={notify} />
        ) : tab === "projetos" ? (
          <Projetos projects={projects} connectors={connectors} metrics={metrics} refresh={() => void refresh()} notify={notify} />
        ) : tab === "agentes" ? (
          <AgentesSkills connectors={connectors} notify={notify} />
        ) : (
          <HooksGates connectors={connectors} notify={notify} />
        )}
      </main>
      {inboxOpen && (
        <InboxDrawer
          items={inbox}
          connectors={connectors}
          onClose={() => setInboxOpen(false)}
          onGoRoom={(projectId) => {
            setRoomFocus({ id: projectId, n: Date.now() });
            setTab("escritorio");
            setInboxOpen(false);
          }}
          onGoPipe={(runId) => {
            setSelectedRun(runId);
            setTab("pipes");
            setInboxOpen(false);
          }}
          onOpenDiff={(sessionId, file) => setDiffFor({ sessionId, file })}
          refresh={() => void refresh()}
          notify={notify}
        />
      )}
      {diffFor &&
        (() => {
          const s = projects.flatMap((p) => p.sessions).find((x) => x.id === diffFor.sessionId);
          if (!s) return null;
          const files = inbox.filter((i) => i.kind === "conflict" && i.sessionIds?.includes(s.id)).map((i) => i.file!);
          return <DiffViewer session={s} conflictFiles={files} docked={inboxOpen} onClose={closeDiff} notify={notify} onCommented={() => void refresh()} />;
        })()}
      {toast && <div className={"toast" + (toast.error ? " error" : "")}>{toast.msg}</div>}
    </div>
  );
}
