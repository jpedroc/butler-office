import { useState } from "react";
import type { Project, Session } from "../../shared/types";
import { api, type ConnectorView } from "../api";
import { OfficeCanvas } from "../office/OfficeCanvas";
import { Badge, STATUS_LABEL } from "../ui";

interface Props {
  projects: Project[];
  connectors: ConnectorView[];
  refresh: () => void;
  notify: (msg: string, error?: boolean) => void;
}

export function Escritorio({ projects, connectors, refresh, notify }: Props) {
  const [night, setNight] = useState(false);
  const [selected, setSelected] = useState<string | null>(projects[0]?.id ?? null);
  const [chat, setChat] = useState("");
  const [chatLog, setChatLog] = useState<{ who: "voce" | "mordomo"; text: string }[]>([
    { who: "mordomo", text: "Olá! Diga o que precisa — eu escolho o agente certo." },
  ]);
  const [openLog, setOpenLog] = useState<string | null>(null);

  const sel = selected ?? projects[0]?.id ?? null;
  const project = projects.find((p) => p.id === sel);
  const special = sel === "hub" || sel === "copa" || sel === "biblioteca";
  const active = (p: Project) => p.sessions.filter((s) => s.status === "running" || s.status === "waiting");
  const allActive = projects.flatMap((p) => active(p).map((s) => ({ ...s, projectName: p.name })));
  const chatProject = project ?? projects[0];
  const conn = (id: string) => connectors.find((c) => c.id === id);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      notify(ok);
      refresh();
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  const sendChat = async () => {
    const msg = chat.trim();
    if (!msg || !chatProject) return;
    setChat("");
    setChatLog((l) => [...l, { who: "voce", text: msg }]);
    try {
      const r = await api.chat({ projectId: chatProject.id, message: msg });
      setChatLog((l) => [...l, { who: "mordomo", text: r.reply }]);
      refresh();
    } catch (e) {
      setChatLog((l) => [...l, { who: "mordomo", text: "⛔ " + (e as Error).message }]);
    }
  };

  const sessionRow = (s: Session & { projectName?: string }) => {
    const c = conn(s.harness);
    const st = STATUS_LABEL[s.status] ?? { text: s.status, tone: "neutral" as const };
    const others = connectors.filter((x) => x.enabled && x.id !== s.harness);
    return (
      <li key={s.id} className="agent-row">
        <div className="agent-top">
          <span className="avatar-dot" style={{ background: c?.avatar.body }}>{c?.avatar.glyph}</span>
          <div className="agent-main">
            <strong>{c?.name ?? s.harness}</strong>
            <span className="muted">{s.task}</span>
          </div>
          <Badge tone={st.tone}>{st.text}</Badge>
        </div>
        <div className="agent-meta">
          <code title="branch">🌿 {s.branch}</code>
          {s.isolated && <Badge tone="purple">worktree isolado</Badge>}
          {s.projectName && <span className="muted">· {s.projectName}</span>}
        </div>
        <div className="agent-actions">
          <button className="btn small ghost" onClick={() => setOpenLog(openLog === s.id ? null : s.id)}>
            {openLog === s.id ? "Fechar log" : "Ver log"}
          </button>
          {s.status === "waiting" && (
            <button className="btn small green" onClick={() => run(() => api.approve(s.id), "Aprovado ✅")}>Aprovar</button>
          )}
          {others.length > 0 && (
            <select
              className="btn small ghost"
              value=""
              aria-label="Handoff"
              onChange={(e) => {
                const to = e.target.value;
                if (to) void run(() => api.handoff({ sessionId: s.id, toHarness: to }), "Handoff para " + to);
              }}
            >
              <option value="">Handoff →</option>
              {others.map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </select>
          )}
        </div>
        {openLog === s.id && <pre className="log">{s.log.join("\n")}</pre>}
      </li>
    );
  };

  return (
    <div className="office-layout">
      <div className="card office-card">
        <div className="office-toolbar">
          <div className="legend">
            {connectors.map((c) => (
              <span key={c.id} className={"legend-item" + (c.enabled ? "" : " off")}>
                <span className="swatch" style={{ background: c.avatar.body }} />
                {c.name}
              </span>
            ))}
          </div>
          <button className="btn small" onClick={() => setNight((n) => !n)}>{night ? "☀️ Dia" : "🌙 Noite"}</button>
        </div>
        <OfficeCanvas projects={projects} connectors={connectors} night={night} selected={sel} onSelect={setSelected} />
        <p className="hint">Clique numa sala para ver quem está trabalhando nela.</p>
      </div>

      <aside className="card inspector">
        {project && !special && (
          <>
            <header className="card-head">
              <h2>🏠 {project.name}</h2>
              <Badge tone="blue">{active(project).length} agentes ativos</Badge>
            </header>
            <div className="card-body">
              <p className="muted small">{project.description}</p>
              <div className="quick-actions">
                <button
                  className="btn nitro"
                  onClick={() =>
                    run(() => api.delegate({ projectId: project.id, prompt: "Rodar teste no emulador mobile", capabilities: ["mobile_emulator"] }), "Delegado ao Nitro ⚡ (mobile_emulator)")
                  }
                >
                  ⚡ Delegar p/ Nitro (mobile_emulator)
                </button>
              </div>
              <ul className="agent-list">{active(project).length ? active(project).map((s) => sessionRow(s)) : <li className="empty">Nenhum agente nesta sala.</li>}</ul>
            </div>
          </>
        )}
        {special && (
          <>
            <header className="card-head">
              <h2>{sel === "hub" ? "🎩 Hub do Mordomo" : sel === "copa" ? "☕ Copa" : "📚 Biblioteca"}</h2>
              <Badge tone="blue">{allActive.length} sessões ativas</Badge>
            </header>
            <div className="card-body">
              {sel === "copa" && <p className="muted small">Agentes sem tarefa descansam aqui até o Mordomo chamar.</p>}
              {sel === "biblioteca" && <p className="muted small">Segundo cérebro: notas, aprendizados e skills (veja a aba Agentes & Skills).</p>}
              <ul className="agent-list">{allActive.map((s) => sessionRow(s))}</ul>
            </div>
          </>
        )}
        <div className="chat">
          <h3>💬 Chat do Mordomo {chatProject && <span className="muted small">· {chatProject.name}</span>}</h3>
          <div className="chat-log">
            {chatLog.slice(-5).map((m, i) => (
              <div key={i} className={"bubble " + m.who}>{m.text}</div>
            ))}
          </div>
          <form
            className="chat-input"
            onSubmit={(e) => {
              e.preventDefault();
              void sendChat();
            }}
          >
            <input value={chat} onChange={(e) => setChat(e.target.value)} placeholder="ex.: testar o checkout no emulador" aria-label="Mensagem para o Mordomo" />
            <button className="btn" type="submit">Enviar</button>
          </form>
        </div>
      </aside>
    </div>
  );
}
