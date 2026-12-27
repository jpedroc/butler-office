import { useState } from "react";
import type { InboxItem } from "../../shared/types";
import { api, type ConnectorView } from "../api";

interface Props {
  items: InboxItem[];
  connectors: ConnectorView[];
  onClose: () => void;
  onGoRoom: (projectId: string) => void;
  onGoPipe: (runId: string) => void;
  onOpenDiff: (sessionId: string, file?: string) => void;
  refresh: () => void;
  notify: (msg: string, error?: boolean) => void;
}

const KIND: Record<string, { icon: string; label: string }> = {
  pipe_gate: { icon: "🔒", label: "Gate de pipe" },
  session_gate: { icon: "⛔", label: "Sessão aguardando aprovação" },
  loop_warning: { icon: "🔁", label: "Limite de voltas automáticas" },
  conflict: { icon: "⚠", label: "Conflito de arquivo" },
};

function InboxCard({ item, connectors, onGoRoom, onGoPipe, onOpenDiff, refresh, notify }: Omit<Props, "items" | "onClose"> & { item: InboxItem }) {
  const [feedback, setFeedback] = useState("");
  const c = connectors.find((x) => x.id === item.harness);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      notify(ok);
      setFeedback("");
      refresh();
    } catch (e) {
      notify((e as Error).message, true);
    }
  };
  const isPipe = item.kind === "pipe_gate" || item.kind === "loop_warning";
  return (
    <li className={"inbox-item " + item.kind}>
      <div className="inbox-head">
        <span className="inbox-kind">{KIND[item.kind]?.icon} {KIND[item.kind]?.label}</span>
        <span className="muted small">{item.projectName}</span>
      </div>
      <strong className="inbox-title">
        {c && (
          <span className="hbadge" style={{ background: c.avatar.body }}>
            {c.avatar.badge}
          </span>
        )}{" "}
        {item.title}
      </strong>
      <p className="muted small inbox-detail">{item.detail}</p>
      {item.kind !== "conflict" && (
        <textarea rows={2} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="Feedback para o agente (opcional ao aprovar)" aria-label={"Feedback: " + item.title} />
      )}
      <div className="inbox-actions">
        {isPipe && (
          <>
            <button className="btn small green" onClick={() => act(() => api.approvePipe(item.runId!, feedback.trim() || undefined), "✅ Aprovado")}>✅ Aprovar</button>
            <button
              className="btn small warn"
              disabled={!feedback.trim()}
              title={feedback.trim() ? "" : "Escreva o feedback"}
              onClick={() => act(() => api.rejectPipe(item.runId!, { feedback: feedback.trim() }), "↩️ Feedback enviado — voltando")}
            >
              ↩️ Enviar feedback / Voltar
            </button>
            <button className="btn small ghost" onClick={() => onGoPipe(item.runId!)}>Ir para o pipe →</button>
          </>
        )}
        {item.kind === "session_gate" && (
          <>
            <button className="btn small green" onClick={() => act(async () => {
              if (feedback.trim()) await api.commentSession(item.sessionId!, { file: "geral", comment: feedback.trim() });
              await api.approve(item.sessionId!);
            }, "✅ Aprovado")}>✅ Aprovar</button>
            <button
              className="btn small warn"
              disabled={!feedback.trim()}
              onClick={() => act(() => api.commentSession(item.sessionId!, { file: "geral", comment: feedback.trim() }), "💬 Feedback enviado ao agente")}
            >
              💬 Enviar feedback
            </button>
            <button className="btn small ghost" onClick={() => onGoRoom(item.projectId)}>Ir para a sala →</button>
          </>
        )}
        {item.kind === "conflict" && (
          <>
            {(item.sessionIds ?? []).map((id) => (
              <button key={id} className="btn small" onClick={() => onOpenDiff(id, item.file)}>🔍 Ver diff {id.slice(0, 4)}</button>
            ))}
            <button className="btn small ghost" onClick={() => onGoRoom(item.projectId)}>Ir para a sala →</button>
          </>
        )}
      </div>
    </li>
  );
}

/** "Esperando você": everything that needs a human, in one place. */
export function InboxDrawer(props: Props) {
  const { items, onClose } = props;
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="card drawer" role="dialog" aria-modal="true" aria-label="Esperando você" onClick={(e) => e.stopPropagation()}>
        <header className="card-head">
          <h2>🔔 Esperando você <span className="count-pill">{items.length}</span></h2>
          <button className="btn small ghost" onClick={onClose} aria-label="Fechar">✕</button>
        </header>
        <div className="card-body drawer-body">
          {items.length === 0 ? (
            <p className="empty">Nada pendente. O Mordomo cuida do resto. 🎩</p>
          ) : (
            <ul className="inbox-list">
              {items.map((it) => (
                <InboxCard key={it.id} item={it} {...props} />
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
