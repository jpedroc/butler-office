import { useCallback, useEffect, useState } from "react";
import type { ButlerChatReply, ButlerStatus, DiscoveredSession, HarnessDiscoveryReport, OfficeStatus, WorkfrontBoard } from "../../shared/types";
import { api, type ConnectorView } from "../api";
import { ChatMarkdown } from "../components/ChatMarkdown";
import { SessionHistoryModal, type HistoryTarget } from "../components/SessionHistoryModal";
import { Card } from "../ui";

interface Props {
  connectors: ConnectorView[];
  status: OfficeStatus | null;
  notify: (msg: string, error?: boolean) => void;
  onOpenAcervo: () => void;
}

const fmt = (iso?: string) => (iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "desconhecida");
const SUGGESTION = "Onde paramos e qual sessão eu retomo?";
const STATUS_TXT: Record<string, { label: string; tone: string }> = {
  supported: { label: "descobre sessões", tone: "ok" },
  resume_only: { label: "só retomada", tone: "warn" },
  blocked: { label: "bloqueado", tone: "bad" },
};

/** Activity text that never claims "ativa" when only a timestamp was observed. */
export function activityText(s: DiscoveredSession): string {
  if (s.activityState === "observed") return "Última atividade observada: " + fmt(s.lastActivityAt);
  if (s.activityState === "running") return "Rodando pelo Butler desde " + fmt(s.startedAt);
  if (s.activityState === "waiting") return "Aguardando aprovação desde " + fmt(s.startedAt);
  return "Encerrada no Butler em " + fmt(s.lastActivityAt);
}

export function Frentes({ connectors, status, notify, onOpenAcervo }: Props) {
  const [board, setBoard] = useState<WorkfrontBoard | null>(null);
  const [report, setReport] = useState<HarnessDiscoveryReport[]>([]);
  const [butler, setButler] = useState<ButlerStatus | null>(null);
  const [log, setLog] = useState<ButlerChatReply[]>([]);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [pendingQ, setPendingQ] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: "", repos: "" });
  const [historyTarget, setHistoryTarget] = useState<HistoryTarget | null>(null);

  const load = useCallback(async () => {
    try {
      const [b, r, s] = await Promise.all([api.board(), api.discoveryReport(), api.butlerStatus()]);
      setBoard(b);
      setReport(r.harnesses);
      setButler(s);
    } catch {
      /* retry on next tick */
    }
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 6000);
    return () => clearInterval(id);
  }, [load]);

  const conn = (id: string) => connectors.find((c) => c.id === id);

  const ask = async (msg: string) => {
    const m = msg.trim();
    if (!m) return;
    setAsking(true);
    setPendingQ(m);
    setQuestion("");
    try {
      const r = await api.butlerChat(m);
      setLog((l) => [...l.slice(-5), r]);
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setAsking(false);
      setPendingQ(null);
    }
  };

  const createFront = async () => {
    try {
      await api.createWorkfront({ name: form.name, repos: form.repos.split(/\n|,/).map((x) => x.trim()).filter(Boolean) });
      setForm({ name: "", repos: "" });
      setCreating(false);
      notify("Frente criada");
      void load();
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  const link = async (frontId: string, key: string) => {
    try {
      await api.linkSession(frontId, key);
      notify("Sessão vinculada");
      void load();
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  const row = (s: DiscoveredSession, extra?: React.ReactNode) => {
    const c = conn(s.harness);
    return (
      <li key={s.key} className="wf-session">
        <span className="hbadge" style={{ background: c?.avatar.body ?? "#888", color: "#fff" }} title={c?.name ?? s.harness}>
          {c?.avatar.badge ?? s.harness.slice(0, 2).toUpperCase()}
        </span>
        <div className="wf-main">
          <div className="wf-top">
            <b>{s.title ?? (c?.name ?? s.harness) + " · " + s.id.slice(0, 8)}</b>
            <span className={"origin-badge " + s.origin}>{s.origin === "existing" ? "existente" : "butler"}</span>
            {s.worktree && <span className="wt-badge">worktree</span>}
          </div>
          <div className="muted small mono">
            {(c?.name ?? s.harness) + " · " + (s.repoName ?? "sem repo") + (s.branch ? " · " + s.branch : "") + " · " + s.id.slice(0, 13)}
          </div>
          <div className={"activity " + s.activityState}>{activityText(s)}</div>
          {extra}
        </div>
        <div className="wf-session-actions">
          <button
            type="button"
            className="btn small ghost"
            onClick={() => setHistoryTarget({ origin: s.origin, harness: s.harness, id: s.id, title: s.title })}
          >
            💬 Ver histórico
          </button>
          {s.resumeCommand && (
            <code className="resume-cmd" title="Comando para VOCÊ retomar no terminal — o Butler não executa">
              {s.resumeCommand.length > 34 ? s.resumeCommand.slice(0, 34) + "…" : s.resumeCommand}
            </code>
          )}
        </div>
      </li>
    );
  };

  const persona = butler?.persona;
  const personaName = persona?.loaded ? persona.sourcePath.split(/[\\/]/).pop() : null;

  return (
    <div className="frentes-page">
      <section className="real-strip">
        {status?.mode === "real" ? <span className="chip-real ok">🟢 Modo real · sem dados demo</span> : <span className="chip-real warn">🧪 Modo demo</span>}
        <button className="chip-real link" onClick={onOpenAcervo} title="Abrir notas do acervo (somente leitura)">
          🧠 Acervo: {status?.brain.configured ? status.brain.root : "não configurado"} {status?.brain.readOnly ? "· somente leitura" : ""}
        </button>
        <span className="chip-real">💾 Dados do Butler: {status?.dataDir}</span>
        <span className="chip-real">🔒 127.0.0.1 · token</span>
      </section>

      <div className="frentes-layout">
        <Card
          title="Frentes de trabalho"
          icon="🧭"
          actions={
            <button className="btn small" onClick={() => setCreating((v) => !v)}>
              {creating ? "Cancelar" : "+ Nova frente"}
            </button>
          }
        >
          {creating && (
            <form
              className="wf-form"
              onSubmit={(e) => {
                e.preventDefault();
                void createFront();
              }}
            >
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Nome (ex.: Checkout & Pagamentos)" aria-label="Nome da frente" />
              <textarea value={form.repos} onChange={(e) => setForm({ ...form, repos: e.target.value })} placeholder="Caminhos absolutos dos repos, um por linha" aria-label="Repos da frente" rows={2} />
              <button className="btn" type="submit" disabled={!form.name.trim()}>Criar frente</button>
            </form>
          )}
          {!board ? (
            <p className="muted">Lendo sessões…</p>
          ) : (
            <div className="wf-rooms">
              {board.fronts.length === 0 && <p className="muted small">Nenhuma frente ainda. Uma frente junta repos, worktrees e sessões de harnesses diferentes numa iniciativa só.</p>}
              {board.fronts.map((f) => {
                const harnesses = [...new Set(f.sessions.map((s) => s.harness))];
                return (
                  <section key={f.workfront.id} className="wf-room">
                    <header>
                      <h3>🏠 {f.workfront.name}</h3>
                      <span className="muted small">{f.sessions.length} sessões · {harnesses.length} harnesses</span>
                    </header>
                    {f.workfront.description && <p className="muted small wf-desc">{f.workfront.description}</p>}
                    <div className="wf-repos">
                      {f.workfront.repos.map((r) => (
                        <span key={r.path} className="repo-chip" title={r.path}>📦 {r.label}</span>
                      ))}
                    </div>
                    <ul className="wf-list">{f.sessions.map((s) => row(s))}</ul>
                  </section>
                );
              })}
              <section className="wf-room unlinked">
                <header>
                  <h3>❔ Sem vínculo</h3>
                  <span className="muted small">{board.unlinked.length} · nunca forço um vínculo ambíguo</span>
                </header>
                {board.unlinked.length === 0 ? (
                  <p className="muted small">Tudo vinculado.</p>
                ) : (
                  <ul className="wf-list">
                    {board.unlinked.map((s) =>
                      row(
                        s,
                        <div className="unlinked-why">
                          <span>⚠ {s.reason}</span>
                          {board.fronts.length > 0 && (
                            <select aria-label={"Vincular " + s.id} value="" onChange={(e) => e.target.value && void link(e.target.value, s.key)}>
                              <option value="">Vincular a…</option>
                              {board.fronts.map((f) => (
                                <option key={f.workfront.id} value={f.workfront.id}>{f.workfront.name}</option>
                              ))}
                            </select>
                          )}
                        </div>,
                      ),
                    )}
                  </ul>
                )}
              </section>
            </div>
          )}
        </Card>

        <Card
          title="Chat do Mordomo"
          icon="🎩"
          actions={
            persona?.loaded ? (
              <span className="persona-badge ok" title={persona.sourcePath + " · sha256 " + persona.sha256Short}>🟢 {personaName} carregado</span>
            ) : (
              <span className="persona-badge warn" title={persona?.reason}>⚠ Contrato de persona não configurado</span>
            )
          }
        >
          <p className="chat-mode">
            <span className="ro-badge">👁 Conversa somente leitura</span> responde só com fatos observados e nunca executa nada.
            {persona?.loaded && <span className="muted small"> · persona sha {persona.sha256Short}</span>}
          </p>
          <div className="butler-log">
            {log.length === 0 && (
              <button className="suggestion" onClick={() => void ask(SUGGESTION)}>💡 {SUGGESTION}</button>
            )}
            {log.map((r, i) => (
              <div key={i} className="butler-turn">
                <div className="bubble voce">{r.question}</div>
                <div className="butler-answer">
                  {(() => {
                    const answered = !!(r.harness?.called && r.harness.reply?.trim());
                    const why = answered
                      ? null
                      : r.harness?.reason ?? (r.harness?.called ? "o " + (r.harness?.id ?? "harness") + " devolveu uma resposta vazia" : "o harness do Mordomo não foi chamado");
                    const context = (
                      <>
                        <h4>📋 Fatos observados</h4>
                        <ul className="facts">
                          {r.facts.slice(0, 8).map((f, j) => (
                            <li key={j} className={"fact " + f.kind}>
                              {f.kind === "session" ? (
                                <>
                                  <b>{f.harness}</b> <span className={"origin-badge " + f.origin}>{f.origin === "existing" ? "existente" : "butler"}</span>{" "}
                                  <code>{f.sessionId?.slice(0, 13)}</code> {f.repo && <>· {f.repo}</>} {f.branch && <>· <code>{f.branch}</code></>}
                                  {f.lastObservedAt && <span className="muted"> · última atividade observada {fmt(f.lastObservedAt)}</span>}
                                </>
                              ) : (
                                f.label
                              )}
                            </li>
                          ))}
                        </ul>
                        <h4>🧠 Inferência / Recomendação</h4>
                        {r.recommendation ? (
                          <div className="recommendation">
                            <p>
                              Retomar <b>{r.recommendation.harness}</b> <code>{r.recommendation.sessionId.slice(0, 13)}</code>
                              {r.recommendation.workfront && <> na frente <b>{r.recommendation.workfront}</b></>} · confiança {r.recommendation.confidence}
                            </p>
                            <p className="muted small">Por quê: {r.recommendation.reason.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (m) => fmt(m))}.</p>
                            {r.recommendation.resumeCommand && (
                              <p className="small">
                                Você retoma com <code>{r.recommendation.resumeCommand}</code>
                              </p>
                            )}
                          </div>
                        ) : (
                          <p className="muted small">{r.text.split("Inferência / Recomendação:")[1]?.trim().split("\n")[0]}</p>
                        )}
                      </>
                    );
                    return (
                      <>
                        {answered && (
                          <div className="bubble mordomo butler-reply" data-testid="butler-reply" style={{ marginBottom: 8 }}>
                            <div className="butler-reply-head"><strong>🎩 Mordomo ({r.harness!.id}):</strong></div>
                            <ChatMarkdown text={r.harness!.reply!} />
                          </div>
                        )}
                        {why && (
                          <p className="harness-warn" data-testid="butler-harness-warning" role="alert">
                            ⚠️ O {r.harness?.id ?? "harness"} não respondeu: {why}. Abaixo estão só os fatos observados pelo Butler.
                          </p>
                        )}
                        {answered ? (
                          <details className="butler-context">
                            <summary>📋 Contexto observado pelo Butler (fatos e recomendação)</summary>
                            {context}
                          </details>
                        ) : (
                          context
                        )}
                      </>
                    );
                  })()}
                  <p className="executed">✋ {r.executed.length === 0 ? "Nada foi executado: nenhuma sessão retomada, nenhuma tarefa delegada, nenhum repo alterado." : r.executed.join(", ")}</p>
                </div>
              </div>
            ))}
            {asking && pendingQ && (
              <div className="butler-turn">
                <div className="bubble voce">{pendingQ}</div>
                <div className="bubble mordomo">🎩 Mordomo pensando{butler?.harness ? " via " + butler.harness : ""}…</div>
              </div>
            )}
          </div>
          <form
            className="chat-input"
            onSubmit={(e) => {
              e.preventDefault();
              void ask(question);
            }}
          >
            <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={SUGGESTION} aria-label="Pergunta para o Mordomo" />
            <button className="btn" type="submit" disabled={asking}>{asking ? "…" : "Perguntar"}</button>
          </form>
          <p className="muted small actions-note">Ações (delegar, retomar, criar hooks e gates) ficam nos botões de ação do Escritório, Pipes e Hooks &amp; Gates — sempre com a sua confirmação.</p>
        </Card>
      </div>

      <div className="grid-2 bottom-panels">
        <Card title="Painel de Descoberta por Harness" icon="🔎">
          <div className="table-wrap">
            <table className="table discovery-table">
              <thead>
                <tr>
                  <th>Harness</th>
                  <th>Status</th>
                  <th>Como</th>
                  <th>Retomar</th>
                  <th>Sessões</th>
                </tr>
              </thead>
              <tbody>
                {report.map((r) => (
                  <tr key={r.harness}>
                    <td>
                      <b>{r.name}</b>
                    </td>
                    <td>
                      <span className={"disc-status " + STATUS_TXT[r.support.status]!.tone}>{STATUS_TXT[r.support.status]!.label}</span>
                    </td>
                    <td className="small" title={r.support.notes}>
                      {r.support.method}
                      {r.error && <div className="login-error">erro: {r.error}</div>}
                    </td>
                    <td>{r.support.resumeCommandTemplate ? <code className="small">{r.support.resumeCommandTemplate}</code> : <span className="muted">—</span>}</td>
                    <td className="num">{r.support.status === "supported" || r.sessionsFound ? r.sessionsFound : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">Leitura só de metadados (id, pasta, branch, horário) — nunca o conteúdo das conversas, sem chamar CLI e sem login. Sem dados, a lista fica vazia: nada é inventado.</p>
        </Card>
        <Card title="Segurança local" icon="🛡️">
          <ul className="security-list">
            <li>✅ Escuta só em <code>{status?.security.bindHost ?? "127.0.0.1"}</code> (loopback; 0.0.0.0 é recusado)</li>
            <li>✅ Host e Origin validados (DNS rebinding / CSRF → 403)</li>
            <li>✅ Token obrigatório em <code>/api</code> e <code>/mcp</code> · você entrou por {status?.security.authMethod === "cookie" ? "cookie HttpOnly" : status?.security.authMethod ?? "token"}</li>
            <li>✅ Hooks com shell (<code>; | &amp;&amp; $( sh -c curl</code>…) recusados via API e MCP</li>
            <li>✅ Nada roda sozinho: sem bootstrap, CLI, agente ou pipe automático</li>
            <li>✅ Acervo em modo somente leitura · symlinks para fora bloqueados</li>
          </ul>
        </Card>
      </div>
      <SessionHistoryModal target={historyTarget} connectors={connectors} onClose={() => setHistoryTarget(null)} />
    </div>
  );
}
