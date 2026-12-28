import { useEffect, useState } from "react";
import type { InboxItem, PipeRun, Project, Session } from "../../shared/types";
import { HarnessBadge, StageDots, isActiveRun, runProgress } from "./Pipes";
import { api, type ConnectorView } from "../api";
import { OfficeCanvas, isActive, orderRooms } from "../office/OfficeCanvas";
import { ChatMarkdown, splitSessionFooter } from "../components/ChatMarkdown";
import { SessionHistoryModal, type HistoryTarget } from "../components/SessionHistoryModal";
import { Badge, STATUS_LABEL } from "../ui";
import { focusPresets, resolveHarnessSelection } from "../connectorChoices";

interface Props {
  projects: Project[];
  connectors: ConnectorView[];
  pipeRuns: PipeRun[];
  onOpenPipe: (runId: string) => void;
  conflicts: InboxItem[];
  onOpenDiff: (sessionId: string) => void;
  focusRoom: { id: string; n: number } | null;
  refresh: () => void;
  notify: (msg: string, error?: boolean) => void;
}

export function Escritorio({ projects, connectors, pipeRuns, onOpenPipe, conflicts, onOpenDiff, focusRoom, refresh, notify }: Props) {
  const [night, setNight] = useState(false);
  const [selected, setSelected] = useState<string | null>(() => orderRooms(projects)[0]?.id ?? null);
  const [chat, setChat] = useState("");
  const [chatLog, setChatLog] = useState<{ who: "voce" | "mordomo"; text: string }[]>([
    { who: "mordomo", text: "Olá! Peça uma tarefa ou diga 'criar skill/hook/gate/agente ...'." },
  ]);
  const [openLog, setOpenLog] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [pendingMsg, setPendingMsg] = useState<string | null>(null);
  const [chatSessions, setChatSessions] = useState<Session[]>([]);
  const [historyTarget, setHistoryTarget] = useState<HistoryTarget | null>(null);
  const [spawn, setSpawn] = useState({ focus: "Back", harness: "" });

  useEffect(() => {
    if (focusRoom) setSelected(focusRoom.id);
  }, [focusRoom]);

  // Default harness = first enabled connector; re-pick if the selected one gets disabled.
  useEffect(() => {
    setSpawn((s) => {
      const next = resolveHarnessSelection(s.harness, connectors);
      return next === s.harness ? s : { ...s, harness: next };
    });
  }, [connectors]);
  const enabled = connectors.filter((c) => c.enabled);
  const presets = focusPresets(connectors);
  // Derived so the very first render already shows an enabled connector (no empty flash before the effect).
  const spawnHarness = resolveHarnessSelection(spawn.harness, connectors);
  const conflictFilesOf = (sessionId: string) => conflicts.filter((c) => c.sessionIds?.includes(sessionId)).map((c) => c.file!);
  const sel = selected ?? orderRooms(projects)[0]?.id ?? null;
  const project = projects.find((p) => p.id === sel);
  const special = sel === "hub" || sel === "copa" || sel === "biblioteca";
  const roomSessions = (p: Project) =>
    [...p.sessions]
      .sort((a, b) => Number(isActive(b)) - Number(isActive(a)) || b.startedAt.localeCompare(a.startedAt))
      .slice(0, 15);
  const activeCount = (p: Project) => p.sessions.filter(isActive).length;
  const allActive = projects.flatMap((p) => p.sessions.filter(isActive).map((s) => ({ ...s, projectName: p.name })));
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

  useEffect(() => {
    if (!sending) return;
    const id = setInterval(() => refresh(), 1500);
    return () => clearInterval(id);
  }, [sending, refresh]);

  const sendChat = async () => {
    const msg = chat.trim();
    if (!msg || sending) return;
    setChat("");
    setSending(true);
    setPendingMsg(msg);
    setChatLog((l) => [...l, { who: "voce", text: msg }]);
    try {
      const r = await api.chat({ projectId: chatProject?.id ?? "", message: msg });
      const reply = (r.reply ?? "").trim() || "⚠️ O Mordomo respondeu vazio.";
      setChatLog((l) => [...l, { who: "mordomo", text: reply }]);
      if (r.session) setChatSessions((prev) => [r.session!, ...prev.filter((x) => x.id !== r.session!.id)].slice(0, 6));
      refresh();
    } catch (e) {
      setChatLog((l) => [...l, { who: "mordomo", text: "⛔ Não consegui enviar: " + (e as Error).message }]);
    } finally {
      setSending(false);
      setPendingMsg(null);
    }
  };

  const sessionRow = (s: Session & { projectName?: string }) => {
    const c = conn(s.harness);
    const st = STATUS_LABEL[s.status] ?? { text: s.status, tone: "neutral" as const };
    const others = connectors.filter((x) => x.enabled && x.id !== s.harness);
    return (
      <li key={s.id} className="agent-row" style={{ borderLeftColor: c?.avatar.body }}>
        <div className="agent-top">
          <span className="avatar-dot" style={{ background: c?.avatar.body }} title={c?.name}>{c?.avatar.badge ?? c?.avatar.glyph}</span>
          <div className="agent-main">
            <strong>
              <span className="focus">{s.focus}</span> <span className="muted small">· {c?.name ?? s.harness}{s.desk >= 4 ? " · sem mesa (+N)" : ""}</span>
            </strong>
            <span className="muted">{s.task}</span>
          </div>
          <Badge tone={st.tone}>{st.text}</Badge>
        </div>
        <div className="agent-meta">
          <code title="branch">🌿 {s.branch}</code>
          {s.isolated && <Badge tone="purple">worktree isolado</Badge>}
          {s.assignedPort && <span className="port-badge" title="Porta do dev server deste worktree">:{s.assignedPort}</span>}
          {s.envIsolated && <span className="env-badge">.env isolado</span>}
          {s.projectName && <span className="muted">· {s.projectName}</span>}
        </div>
        {conflictFilesOf(s.id).length > 0 && (
          <div className="conflict-badge" title={conflictFilesOf(s.id).join(", ")}>
            ⚠ Conflito em {conflictFilesOf(s.id)[0]}
            {conflictFilesOf(s.id).length > 1 ? " +" + (conflictFilesOf(s.id).length - 1) : ""}
          </div>
        )}
        <div className="agent-actions">
          <button className="btn small" onClick={() => setHistoryTarget({ origin: "butler", harness: s.harness, id: s.id, title: s.task })}>💬 Ver histórico</button>
          <button className="btn small ghost" onClick={() => onOpenDiff(s.id)}>🔍 Ver diff</button>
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
          <button className="btn small ghost" onClick={() => run(() => api.stop(s.id), "Sessão encerrada")}>Encerrar</button>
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
        <p className="hint">Cada personagem numa mesa é uma sessão: a placa mostra o foco e a cor do uniforme + selo mostram o harness. Clique numa sala para ver todas.</p>
      </div>

      <aside className="card inspector">
        {project && !special && (
          <>
            <header className="card-head">
              <h2>🏠 {project.name}</h2>
              <Badge tone="blue">{activeCount(project)} sessões ativas</Badge>
            </header>
            {conflicts.filter((c) => c.projectId === project.id).length > 0 && (
              <div className="room-conflicts">
                {conflicts
                  .filter((c) => c.projectId === project.id)
                  .map((c) => (
                    <span key={c.id} className="conflict-badge">⚠ Conflito em {c.file}</span>
                  ))}
              </div>
            )}
            <div className="card-body">
              {pipeRuns
                .filter((r) => r.projectId === project.id && isActiveRun(r))
                .map((r) => {
                  const pr = runProgress(r);
                  const st = r.stages[r.current];
                  return (
                    <div key={r.id} className={"pipe-strip " + r.status}>
                      <div className="pipe-strip-head">
                        <span>
                          🛤️ <strong>Pipe: {r.pipeName}</strong> · {pr.pos}/{pr.total} {pr.stage} <HarnessBadge id={st?.harness} connectors={connectors} />
                        </span>
                        <button className="btn small" onClick={() => onOpenPipe(r.id)}>Ver pipe →</button>
                      </div>
                      <div className="pipe-strip-body">
                        <StageDots run={r} />
                        <span className="muted small">{r.status === "waiting_approval" ? "🔒 aguardando sua aprovação" : r.title}</span>
                      </div>
                    </div>
                  );
                })}
              <form
                className="spawn"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!spawnHarness) return notify("Nenhum conector ativo para abrir a sessão", true);
                  void run(
                    () => api.delegate({ projectId: project.id, prompt: spawn.focus + " — sessão iniciada pelo inspetor", harness: spawnHarness, focus: spawn.focus }),
                    "Nova sessão " + spawnHarness + " [" + spawn.focus + "]",
                  );
                }}
              >
                <input list="focus-presets" value={spawn.focus} onChange={(e) => setSpawn({ ...spawn, focus: e.target.value })} aria-label="Foco da sessão" placeholder="Foco" required maxLength={14} />
                <datalist id="focus-presets">
                  {presets.map((f) => (
                    <option key={f} value={f} />
                  ))}
                </datalist>
                <select value={spawnHarness} onChange={(e) => setSpawn({ ...spawn, harness: e.target.value })} aria-label="Harness" disabled={!enabled.length}>
                  {!enabled.length && <option value="">Nenhum conector ativo</option>}
                  {enabled.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
                <button className="btn" type="submit" disabled={!spawnHarness}>+ Sessão</button>
              </form>
              <ul className="agent-list">{roomSessions(project).length ? roomSessions(project).map((s) => sessionRow(s)) : <li className="empty">Nenhuma sessão nesta sala.</li>}</ul>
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
              {sel === "copa" && <p className="muted small">Harnesses sem sessão descansam aqui até o Mordomo chamar.</p>}
              {sel === "biblioteca" && <p className="muted small">Segundo cérebro: notas, aprendizados e skills (veja a aba Agentes & Skills).</p>}
              <ul className="agent-list">{allActive.map((s) => sessionRow(s))}</ul>
            </div>
          </>
        )}
        <div className="chat">
          <h3>💬 Mordomo {chatProject && <span className="muted small">· {chatProject.name}</span>}</h3>
          <div className="chat-log">
            {chatLog.slice(-8).map((m, i) => {
              if (m.who === "voce") {
                return (
                  <div key={i} className="bubble voce" style={{ whiteSpace: "pre-wrap" }}>
                    {m.text}
                  </div>
                );
              }
              const { body, footer } = splitSessionFooter(m.text);
              return (
                <div key={i} className="bubble mordomo">
                  <ChatMarkdown text={body} />
                  {footer && <div className="chat-session-footer">{footer}</div>}
                </div>
              );
            })}
            {sending && pendingMsg && <div className="bubble mordomo">🎩 Mordomo pensando…</div>}
          </div>
          {chatSessions.length > 0 && (
            <ul className="agent-list chat-sessions" data-testid="escritorio-chat-sessions">
              {chatSessions.map((sess) => sessionRow(sess))}
            </ul>
          )}
          <form
            className="chat-input"
            onSubmit={(e) => {
              e.preventDefault();
              void sendChat();
            }}
          >
            <input value={chat} onChange={(e) => setChat(e.target.value)} placeholder="Pergunte ao Mordomo ou peça uma tarefa" aria-label="Mensagem para o Mordomo" />
            <button className="btn" type="submit" disabled={sending}>{sending ? "…" : "Enviar"}</button>
          </form>
        </div>
      </aside>
      <SessionHistoryModal target={historyTarget} connectors={connectors} onClose={() => setHistoryTarget(null)} />
    </div>
  );
}
