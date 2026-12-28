import { useEffect, useState } from "react";
import type { SessionHistory } from "../../shared/types";
import { api, type ConnectorView } from "../api";
import { ChatMarkdown, splitSessionFooter } from "./ChatMarkdown";

export interface HistoryTarget {
  origin: "butler" | "existing";
  harness: string;
  id: string;
  title?: string;
}

interface Props {
  target: HistoryTarget | null;
  connectors: ConnectorView[];
  onClose: () => void;
}

const fmt = (iso?: string) => (iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : null);

export function SessionHistoryModal({ target, connectors, onClose }: Props) {
  const [data, setData] = useState<SessionHistory | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) {
      setData(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    api
      .sessionHistory(target.origin, target.harness, target.id)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message || "Falha ao carregar histórico");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [target, onClose]);

  if (!target) return null;
  const conn = connectors.find((c) => c.id === target.harness);
  const title = data?.title || target.title || (conn?.name ?? target.harness) + " · " + target.id.slice(0, 13);

  return (
    <div
      className="history-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Histórico da sessão"
      data-testid="session-history-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="history-modal card">
        <header className="card-head history-head">
          <div className="history-title-wrap">
            <span className="hbadge" style={{ background: conn?.avatar.body ?? "#888", color: "#fff" }}>
              {conn?.avatar.badge ?? target.harness.slice(0, 2).toUpperCase()}
            </span>
            <div className="history-title-text">
              <h2>💬 {title}</h2>
              <div className="muted small mono">
                {conn?.name ?? target.harness} ·{" "}
                <span className={"origin-badge " + target.origin}>{target.origin === "existing" ? "existente" : "butler"}</span> ·{" "}
                <code>{target.id.slice(0, 18)}</code>
                {data?.projectName && <> · {data.projectName}</>}
                {fmt(data?.lastActivityAt ?? data?.startedAt) && <> · {fmt(data?.lastActivityAt ?? data?.startedAt)}</>}
              </div>
            </div>
          </div>
          <div className="history-head-actions">
            <span className="ro-badge">👁 Somente leitura</span>
            <button type="button" className="btn small ghost" onClick={onClose} aria-label="Fechar histórico">
              ✕ Fechar
            </button>
          </div>
        </header>

        <div className="history-body">
          {loading && <p className="muted">Carregando histórico da sessão…</p>}
          {error && (
            <p className="harness-warn" role="alert">
              ⚠️ Não foi possível ler o histórico: {error}
            </p>
          )}
          {!loading && !error && data?.note && (
            <p className="history-note" data-testid="history-note">
              ℹ️ {data.note}
            </p>
          )}
          {!loading && !error && data && data.messages.length > 0 && (
            <div className="history-messages" data-testid="history-messages">
              {data.messages.map((m, i) => {
                if (m.role === "user") {
                  return (
                    <div key={i} className="history-msg voce">
                      <div className="history-msg-meta">
                        <strong>Você</strong>
                        {fmt(m.at) && <span className="muted small"> · {fmt(m.at)}</span>}
                      </div>
                      <div className="bubble voce" style={{ whiteSpace: "pre-wrap" }}>
                        {m.text}
                      </div>
                    </div>
                  );
                }
                if (m.role === "system") {
                  return (
                    <div key={i} className="history-msg system">
                      <div className="history-msg-meta">
                        <strong>Sistema</strong>
                        {fmt(m.at) && <span className="muted small"> · {fmt(m.at)}</span>}
                      </div>
                      <pre className="log">{m.text}</pre>
                    </div>
                  );
                }
                const { body, footer } = splitSessionFooter(m.text);
                return (
                  <div key={i} className="history-msg mordomo">
                    <div className="history-msg-meta">
                      <strong>🎩 {conn?.name ?? target.harness}</strong>
                      {fmt(m.at) && <span className="muted small"> · {fmt(m.at)}</span>}
                    </div>
                    <div className="bubble mordomo">
                      <ChatMarkdown text={body} />
                      {footer && <div className="chat-session-footer">{footer}</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {!loading && !error && data && data.messages.length === 0 && !data.note && (
            <p className="muted">Nenhuma mensagem registrada nesta sessão.</p>
          )}
        </div>
      </div>
    </div>
  );
}
