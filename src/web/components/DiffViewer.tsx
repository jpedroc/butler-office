import { useEffect, useState } from "react";
import type { Session, SessionDiff } from "../../shared/types";
import { api } from "../api";

interface Props {
  session: Session;
  conflictFiles?: string[];
  onClose: () => void;
  notify: (msg: string, error?: boolean) => void;
  onCommented?: () => void;
  /** Leaves room for the open inbox drawer on wide screens. */
  docked?: boolean;
}

/** Quick diff viewer: colored +/- lines, click a line to comment, send the comment back to the agent. */
export function DiffViewer({ session, conflictFiles = [], onClose, notify, onCommented, docked }: Props) {
  const [diff, setDiff] = useState<SessionDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<{ file: string; line?: number } | null>(null);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .sessionDiff(session.id)
      .then((d) => {
        if (!alive) return;
        setDiff(d);
        const first = d.files[0];
        if (first) setTarget({ file: first.path });
      })
      .catch((e: Error) => alive && setError(e.message));
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      alive = false;
      window.removeEventListener("keydown", onKey);
    };
  }, [session.id, onClose]);

  const send = async () => {
    if (!target || !comment.trim()) return;
    setSending(true);
    try {
      await api.commentSession(session.id, { file: target.file, line: target.line, comment: comment.trim() });
      notify("💬 Comentário enviado para " + session.harness + " [" + session.focus + "]");
      setComment("");
      onCommented?.();
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className={"modal-backdrop" + (docked ? " docked" : "")} role="dialog" aria-modal="true" aria-label={"Diff da sessão " + session.focus} onClick={onClose}>
      <div className="card modal diff-modal" onClick={(e) => e.stopPropagation()}>
        <header className="card-head">
          <h2>
            🔍 Diff · <span className="focus">{session.focus}</span> <span className="muted small">{session.harness} · {session.branch}</span>
          </h2>
          <button className="btn small ghost" onClick={onClose} aria-label="Fechar diff">✕</button>
        </header>
        <div className="card-body diff-body">
          {error && <p className="muted">⛔ {error}</p>}
          {!diff && !error && <p className="muted">Carregando diff…</p>}
          {diff && (
            <>
              <p className="muted small">
                {diff.mode === "git" ? "git diff real do worktree" : "modo demo: diff de exemplo gerado a partir dos arquivos da sessão"} · {diff.files.length} arquivo(s) · clique numa linha para comentar
              </p>
              {diff.files.length === 0 && <p className="muted">Nenhuma alteração ainda.</p>}
              {diff.files.map((f) => (
                <section key={f.path} className={"diff-file" + (conflictFiles.includes(f.path) ? " conflict" : "")}>
                  <header className="diff-file-head">
                    <code>{f.path}</code>
                    {conflictFiles.includes(f.path) && <span className="conflict-badge">⚠ Conflito</span>}
                    <span className="diff-stat">
                      <span className="add">+{f.additions}</span> <span className="del">−{f.deletions}</span>
                    </span>
                  </header>
                  {f.hunks.map((h, hi) => (
                    <div key={hi} className="diff-hunk">
                      <div className="diff-hunk-head">{h.header}</div>
                      {h.lines.map((l, li) => {
                        const ln = l.newLine ?? l.oldLine;
                        const sel = target?.file === f.path && target.line === ln && l.type !== "del";
                        return (
                          <button
                            key={li}
                            type="button"
                            className={"diff-line " + l.type + (sel ? " selected" : "")}
                            onClick={() => setTarget({ file: f.path, line: l.newLine ?? l.oldLine })}
                            title="Comentar nesta linha"
                          >
                            <span className="ln">{l.oldLine ?? ""}</span>
                            <span className="ln">{l.newLine ?? ""}</span>
                            <span className="sign">{l.type === "add" ? "+" : l.type === "del" ? "−" : " "}</span>
                            <span className="code">{l.text || " "}</span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </section>
              ))}
            </>
          )}
        </div>
        <footer className="diff-comment">
          <label className="fb-label" htmlFor="diff-comment">
            Comentar e mandar p/ agente {target && <code className="small">{target.file + (target.line ? ":" + target.line : "")}</code>}
          </label>
          <div className="diff-comment-row">
            <textarea id="diff-comment" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="ex.: trate o carrinho vazio antes de chamar o gateway" />
            <button className="btn" disabled={!target || !comment.trim() || sending} onClick={() => void send()}>
              💬 Comentar e mandar p/ agente
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
