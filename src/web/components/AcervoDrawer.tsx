import { useEffect, useState } from "react";
import type { BrainNote, BrainTree } from "../../shared/types";
import { api } from "../api";

const KIND_ICON: Record<string, string> = { index: "🗂️", projects: "📁", reflections: "💭", setup: "⚙️", other: "📄" };

/** Read-only browser for the second brain: opens ONE note when the user clicks it. */
export function AcervoDrawer({ onClose, notify, initialPath }: { onClose: () => void; notify: (m: string, e?: boolean) => void; initialPath?: string }) {
  const [tree, setTree] = useState<BrainTree | null>(null);
  const [note, setNote] = useState<BrainNote | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  useEffect(() => {
    api
      .brainTree()
      .then((t) => {
        setTree(t);
        setOpen(Object.fromEntries(t.sections.slice(0, 3).map((s) => [s.key, true])));
      })
      .catch((e: Error) => notify(e.message, true));
  }, [notify]);

  const openNote = async (path: string) => {
    try {
      setNote(await api.brainNote(path));
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  useEffect(() => {
    if (initialPath) void openNote(initialPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPath]);

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="card drawer acervo" role="dialog" aria-label="Notas do Acervo" onClick={(e) => e.stopPropagation()}>
        <header className="card-head">
          <h2>📚 Notas do Acervo <span className="ro-badge">somente leitura</span></h2>
          <button className="btn small ghost" onClick={onClose} aria-label="Fechar acervo">✕</button>
        </header>
        <div className="drawer-body acervo-body">
          {!tree ? (
            <p className="muted">Lendo o acervo…</p>
          ) : !tree.configured ? (
            <p className="muted">Segundo cérebro não configurado ({tree.reason}). Defina <code>brainDir</code> no butler-office.config.yaml.</p>
          ) : (
            <>
              <p className="muted small">
                <b>{tree.root}</b> · {tree.totalNotes} notas · abre só o que você clicar, nada é copiado ou alterado
                {tree.blockedSymlinks ? " · " + tree.blockedSymlinks + " link(s) para fora bloqueado(s)" : ""}
              </p>
              <nav className="acervo-tree" aria-label="Pastas do acervo">
                {tree.sections.map((s) => (
                  <div key={s.key} className="acervo-section">
                    <button className="acervo-folder" onClick={() => setOpen((o) => ({ ...o, [s.key]: !o[s.key] }))} aria-expanded={!!open[s.key]}>
                      {open[s.key] ? "▾" : "▸"} {KIND_ICON[s.kind]} {s.label} <span className="muted small">({s.notes.length})</span>
                    </button>
                    {open[s.key] && (
                      <ul>
                        {s.notes.slice(0, 60).map((n) => (
                          <li key={n.path}>
                            <button className={"acervo-note" + (note?.path === n.path ? " on" : "")} onClick={() => void openNote(n.path)} title={n.path}>
                              {n.path.slice(s.dir.length + 1)}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
                {tree.rootNotes.map((n) => (
                  <button key={n.path} className={"acervo-note" + (note?.path === n.path ? " on" : "")} onClick={() => void openNote(n.path)}>
                    📄 {n.path}
                  </button>
                ))}
              </nav>
              {note && (
                <article className="note-view" aria-label={"Nota " + note.path}>
                  <header>
                    <b>{note.path}</b>
                    <span className="ro-badge">🔒 somente leitura</span>
                    <span className="muted small">modificada em {new Date(note.mtimeMs).toLocaleString("pt-BR")}</span>
                  </header>
                  <pre>{note.content}</pre>
                </article>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
