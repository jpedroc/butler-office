import { useEffect, useState } from "react";
import type { PipeRun, PipeRunStage, PipeTemplate, Project, UsageMetrics } from "../../shared/types";
import { api, type ConnectorView } from "../api";
import { Badge, Card } from "../ui";
import { pipeChatExample } from "../connectorChoices";

interface Props {
  projects: Project[];
  connectors: ConnectorView[];
  runs: PipeRun[];
  metrics: UsageMetrics | null;
  selectedRunId: string | null;
  onSelectRun: (id: string) => void;
  refresh: () => void;
  notify: (msg: string, error?: boolean) => void;
}

export const STAGE_LABEL: Record<string, { text: string; tone: "green" | "yellow" | "red" | "blue" | "neutral" }> = {
  pending: { text: "pendente", tone: "neutral" },
  running: { text: "rodando", tone: "yellow" },
  waiting_approval: { text: "aguardando aprovação", tone: "red" },
  done: { text: "concluída", tone: "green" },
  rejected: { text: "rejeitada", tone: "red" },
};
const RUN_LABEL: Record<string, { text: string; tone: "green" | "yellow" | "red" | "blue" | "neutral" }> = {
  running: { text: "rodando", tone: "yellow" },
  waiting_approval: { text: "🔒 aguardando aprovação", tone: "red" },
  done: { text: "concluído", tone: "green" },
  rejected: { text: "rejeitado", tone: "red" },
};
const ICON: Record<string, string> = { done: "✓", running: "⚙", waiting_approval: "🔒", rejected: "✕" };

/** Index of the stage that is "where the pipe is" (1-based label, e.g. 5/7). */
export const runProgress = (r: PipeRun) => {
  const st = r.stages[r.current];
  const done = r.status === "done";
  return { pos: done ? r.stages.length : r.current + 1, total: r.stages.length, stage: done ? "concluído" : st?.name ?? "" };
};
export const isActiveRun = (r: PipeRun) => r.status === "running" || r.status === "waiting_approval";

export function HarnessBadge({ id, connectors }: { id?: string; connectors: ConnectorView[] }) {
  const c = connectors.find((x) => x.id === id);
  if (!c) return <span className="hbadge auto">AU</span>;
  return (
    <span className="hbadge" style={{ background: c.avatar.body }} title={c.name}>
      {c.avatar.badge ?? c.id.slice(0, 2).toUpperCase()}
    </span>
  );
}

/** Compact progress dots (used in the Escritório inspector too). */
export function StageDots({ run }: { run: PipeRun }) {
  return (
    <span className="stage-dots" aria-hidden>
      {run.stages.map((s, i) => (
        <span key={s.id + i} className={"sdot " + s.status + (i === run.current && isActiveRun(run) ? " current" : "")} title={s.name} />
      ))}
    </span>
  );
}

/** Feedback box + rollback target + decision buttons for the current stage. */
function StageControls({ run, index, act }: { run: PipeRun; index: number; act: (fn: () => Promise<unknown>, ok: string) => Promise<void> }) {
  const stage = run.stages[index]!;
  const earlier = run.stages.slice(0, index);
  const ruleIdx = stage.onRejectStageId ? run.stages.findIndex((s) => s.id === stage.onRejectStageId) : -1;
  const defaultTarget = ruleIdx >= 0 && ruleIdx <= index ? run.stages[ruleIdx]!.id : (earlier[earlier.length - 1]?.id ?? stage.id);
  const [feedback, setFeedback] = useState("");
  const [target, setTarget] = useState(defaultTarget);
  const targetName = run.stages.find((s) => s.id === target)?.name ?? "";
  return (
    <div className="stage-controls">
      <label className="fb-label" htmlFor={"fb-" + run.id}>Feedback / comentário para o agente</label>
      <textarea
        id={"fb-" + run.id}
        rows={2}
        value={feedback}
        onChange={(e) => setFeedback(e.target.value)}
        placeholder={stage.status === "waiting_approval" ? "Opcional ao aprovar · obrigatório ao pedir ajuste" : "O que precisa mudar?"}
      />
      <div className="controls-row">
        <label className="target-pick">
          <span className="muted small">Destino ao pedir ajuste</span>
          <select aria-label="Destino ao pedir ajuste" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value={stage.id}>Refazer esta etapa</option>
            {[...earlier].reverse().map((s) => (
              <option key={s.id} value={s.id}>Voltar p/ {s.name}</option>
            ))}
          </select>
        </label>
        <div className="stage-actions">
          {stage.status === "waiting_approval" ? (
            <button className="btn green" onClick={() => act(() => api.approvePipe(run.id, feedback.trim() || undefined), "✅ Aprovado — seguindo o pipe")}>✅ Aprovar e continuar</button>
          ) : (
            <button className="btn" onClick={() => act(() => api.advancePipe(run.id), "⏭ Etapa avançada")}>⏭ Avançar etapa</button>
          )}
          {stage.status !== "pending" && (
            <button
              className="btn warn"
              disabled={!feedback.trim()}
              title={feedback.trim() ? "" : "Escreva o feedback para o agente"}
              onClick={() =>
                act(
                  () => api.rejectPipe(run.id, { feedback: feedback.trim(), targetStageId: target }),
                  target === stage.id ? "↩️ Refazendo " + stage.name + " com o seu feedback" : "↩️ Voltando para " + targetName + " com o seu feedback",
                )
              }
            >
              ↩️ Pedir ajuste / Voltar
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function Pipes({ projects, connectors, metrics, runs, selectedRunId, onSelectRun, refresh, notify }: Props) {
  const [templates, setTemplates] = useState<PipeTemplate[]>([]);
  const [mode, setMode] = useState<"quick" | "full">("full");
  const [quickHarness, setQuickHarness] = useState("auto");
  const [form, setForm] = useState({ projectId: "", pipeId: "", title: "" });
  const [stageIdx, setStageIdx] = useState<number | null>(null);
  const [builder, setBuilder] = useState<{ name: string; description: string; stages: { name: string; harness: string; requiresApproval: boolean }[] } | null>(null);

  const loadTemplates = async () => {
    try {
      setTemplates(await api.pipes());
    } catch (e) {
      notify((e as Error).message, true);
    }
  };
  useEffect(() => {
    void loadTemplates();
  }, []);

  const run = runs.find((r) => r.id === selectedRunId) ?? runs.find(isActiveRun) ?? runs[0];
  useEffect(() => {
    setStageIdx(null);
  }, [run?.id]);
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  const sel = run ? stageIdx ?? run.current : 0;
  const stage = run?.stages[sel];

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      notify(ok);
      refresh();
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  const sessionLog = (s?: PipeRunStage) => {
    if (!s?.sessionId || !run) return [];
    return projects.find((p) => p.id === run.projectId)?.sessions.find((x) => x.id === s.sessionId)?.log ?? [];
  };

  const projectId = form.projectId || projects[0]?.id || "";
  const pipeId = form.pipeId || templates[0]?.id || "";

  return (
    <div className="stack pipes">
      <section className="card launch-bar">
        <form
          className="launch-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (mode === "quick") {
              void act(async () => {
                await api.quick({ projectId, prompt: form.title, harness: quickHarness === "auto" ? undefined : quickHarness });
                setForm({ ...form, title: "" });
              }, "⚡ 1 agente na tarefa — sem troca de harness");
              return;
            }
            void act(async () => {
              const r = await api.startPipe({ pipeId, projectId, title: form.title });
              onSelectRun(r.id);
              setForm({ ...form, title: "" });
            }, "▶ Pipe disparado");
          }}
        >
          <strong className="launch-title">🚀 Disparar</strong>
          <div className="mode-toggle" role="radiogroup" aria-label="Modo">
            <button type="button" role="radio" aria-checked={mode === "quick"} className={mode === "quick" ? "on" : ""} onClick={() => setMode("quick")} title="Correções pequenas: 1 sessão focada, sem imposto de token">
              ⚡ Modo Rápido (1 agente)
            </button>
            <button type="button" role="radio" aria-checked={mode === "full"} className={mode === "full" ? "on" : ""} onClick={() => setMode("full")} title="Features maiores: etapas, harnesses e gates">
              🗺 Pipe Completo
            </button>
          </div>
          <select aria-label="Projeto" value={projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          {mode === "full" ? (
            <select aria-label="Pipe" value={pipeId} onChange={(e) => setForm({ ...form, pipeId: e.target.value })}>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name} ({t.stages.length} etapas)</option>
              ))}
            </select>
          ) : (
            <select aria-label="Agente" value={quickHarness} onChange={(e) => setQuickHarness(e.target.value)}>
              <option value="auto">auto (por capacidade)</option>
              {connectors.filter((c) => c.enabled).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          )}
          <input
            aria-label="Título da tarefa"
            placeholder={mode === "quick" ? "Correção pequena (ex.: typo no rodapé)" : "Título da tarefa (ex.: Checkout mobile v2)"}
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            required={mode === "quick"}
          />
          <button className="btn" type="submit" disabled={!projectId || (mode === "full" && !pipeId)}>{mode === "quick" ? "⚡ Rodar rápido" : "▶ Rodar pipe"}</button>
        </form>
      </section>

      <Card
        title={run ? run.title : "Nenhum pipe rodando"}
        icon="🛤️"
        actions={run && <Badge tone={RUN_LABEL[run.status]?.tone ?? "neutral"}>{RUN_LABEL[run.status]?.text ?? run.status}</Badge>}
      >
        {runs.length > 0 && (
          <div className="run-chips" role="tablist" aria-label="Pipe runs">
            {runs.map((r) => {
              const pr = runProgress(r);
              return (
                <button key={r.id} role="tab" aria-selected={r.id === run?.id} className={"run-chip " + r.status + (r.id === run?.id ? " active" : "")} onClick={() => onSelectRun(r.id)}>
                  <strong>{r.title}</strong>
                  <span className="muted small">{projectName(r.projectId)} · {r.pipeName} · {pr.pos}/{pr.total}</span>
                </button>
              );
            })}
          </div>
        )}
        {run ? (
          <>
            {run.warning && <div className="loop-warning">{run.warning}</div>}
            {(() => {
              const u = metrics?.pipes.find((p) => p.runId === run.id);
              return u?.tokenTaxWarning ? <div className="tax-warning">💸 {u.tokenTaxWarning}</div> : null;
            })()}
            <div className="track" role="list" aria-label={"Etapas do pipe " + run.pipeName}>
              {run.stages.map((s, i) => (
                <div key={s.id + i} className={"track-step " + s.status + (i === run.current && isActiveRun(run) ? " current" : "") + (i === sel ? " selected" : "")} role="listitem">
                  {i > 0 && <span className={"track-line " + (run.stages[i - 1]!.status === "done" ? "done" : "")} />}
                  <button className="track-node" onClick={() => setStageIdx(i)} aria-label={s.name + ": " + (STAGE_LABEL[s.status]?.text ?? s.status)}>
                    <span className="node-icon">{ICON[s.status] ?? i + 1}</span>
                    {s.requiresApproval && <span className="node-gate" title="Gate humano">🔒</span>}
                  </button>
                  <span className="track-name">{s.name}</span>
                  <HarnessBadge id={s.harness} connectors={connectors} />
                </div>
              ))}
            </div>
            {stage && (
              <div className={"stage-detail " + stage.status}>
                <div className="stage-head">
                  <div>
                    <h3>
                      {sel + 1}/{run.stages.length} · {stage.name} <HarnessBadge id={stage.harness} connectors={connectors} />
                    </h3>
                    <div className="muted small">
                      {projectName(run.projectId)} · {connectors.find((c) => c.id === stage.harness)?.name ?? "auto"}
                      {stage.capability ? " · " + stage.capability : ""}
                      {stage.sessionId ? " · sessão " + stage.sessionId : ""}
                      {stage.attempts > 1 ? " · tentativa " + stage.attempts : ""}
                    </div>
                  </div>
                  <Badge tone={STAGE_LABEL[stage.status]?.tone ?? "neutral"}>{STAGE_LABEL[stage.status]?.text ?? stage.status}</Badge>
                </div>
                <p className="stage-instr">{stage.instructions || "Sem instruções."}</p>
                {stage.status === "waiting_approval" && !stage.guardPaused && (
                  <div className="gate-banner">
                    {stage.approvalTiming === "after" && stage.finishedAt
                      ? "🔒 Gate humano: valide o resultado desta etapa antes de seguir."
                      : "🔒 Gate humano: esta etapa só roda com a sua aprovação."}
                  </div>
                )}
                {(stage.notes ?? []).length > 0 && (
                  <ul className="stage-notes">
                    {(stage.notes ?? []).slice(-3).map((n, k) => (
                      <li key={k}>💬 {n}</li>
                    ))}
                  </ul>
                )}
                {stage.outputSummary && <p className="stage-out">📝 {stage.outputSummary}</p>}
                {sessionLog(stage).length > 0 && <pre className="log">{sessionLog(stage).slice(-6).join("\n")}</pre>}
                {sel === run.current && (isActiveRun(run) || run.status === "rejected") ? (
                  <StageControls key={run.id + stage.id + stage.attempts + stage.status} run={run} index={sel} act={act} />
                ) : (
                  <p className="muted small">{sel < run.current || run.status === "done" ? "Etapa já passou." : "Etapa futura — chega a vez dela depois de " + run.stages[run.current]?.name + "."}</p>
                )}
              </div>
            )}
            {run.history.length > 0 && (
              <div className="run-history">
                <h4>🔁 Histórico de voltas / feedbacks</h4>
                <ul>
                  {[...run.history].reverse().map((h, k) => {
                    const nm = (id: string) => run.stages.find((x) => x.id === id)?.name ?? id;
                    return (
                      <li key={k} className={h.kind}>
                        <span className="h-icon">{h.kind === "rollback" ? "↩" : "💬"}</span>
                        <span className="h-by" title={h.by === "human" ? "humano" : "agente"}>{h.by === "human" ? "👤" : "🤖"}</span>
                        <strong>{nm(h.fromStageId)} → {nm(h.toStageId)}</strong>
                        {h.feedback && <span className="h-fb">: “{h.feedback}”</span>}
                        <span className="muted small h-at">{new Date(h.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </>
        ) : (
          <p className="muted">Dispare um pipe acima para ver as etapas andando aqui.</p>
        )}
      </Card>

      <div className="grid-2">
        <Card title="Templates de Pipe" icon="📐" actions={!builder && <button className="btn small" onClick={() => setBuilder({ name: "", description: "", stages: [{ name: "Codar", harness: "auto", requiresApproval: false }, { name: "Revisar", harness: "auto", requiresApproval: false }] })}>+ Novo pipe</button>}>
          <ul className="list">
            {templates.map((t) => (
              <li key={t.id} className="list-row tpl">
                <div className="grow">
                  <div className="row-title">
                    <strong>{t.name}</strong>
                    <span className="muted small">{t.stages.length} etapas</span>
                    <button
                      type="button"
                      className="btn-remove"
                      title={"Remover " + t.name}
                      onClick={() => {
                        if (!window.confirm("Remover o pipe " + t.name + "?")) return;
                        void act(async () => {
                          await api.deletePipe(t.id);
                          await loadTemplates();
                        }, "Pipe removido");
                      }}
                    >
                      ✕
                    </button>
                  </div>
                  {t.description && <div className="muted small">{t.description}</div>}
                  <div className="tpl-stages">
                    {t.stages.map((s, i) => (
                      <span key={s.id} className="tpl-stage">
                        {i > 0 && <span className="arrow">→</span>}
                        <HarnessBadge id={s.harness === "auto" ? undefined : s.harness} connectors={connectors} /> {s.name}
                        {s.requiresApproval && " 🔒"}
                      </span>
                    ))}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="+ Novo pipe" icon="🧩">
          {builder ? (
            <form
              className="form builder"
              onSubmit={(e) => {
                e.preventDefault();
                void act(async () => {
                  await api.createPipe(builder);
                  setBuilder(null);
                  await loadTemplates();
                }, "🧩 Pipe criado");
              }}
            >
              <input placeholder="Nome do pipe" value={builder.name} onChange={(e) => setBuilder({ ...builder, name: e.target.value })} required />
              <input placeholder="Descrição (opcional)" value={builder.description} onChange={(e) => setBuilder({ ...builder, description: e.target.value })} />
              <ol className="builder-stages">
                {builder.stages.map((s, i) => (
                  <li key={i}>
                    <input
                      aria-label={"Etapa " + (i + 1)}
                      placeholder={"Etapa " + (i + 1)}
                      value={s.name}
                      required
                      onChange={(e) => setBuilder({ ...builder, stages: builder.stages.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
                    />
                    <select aria-label="Harness da etapa" value={s.harness} onChange={(e) => setBuilder({ ...builder, stages: builder.stages.map((x, j) => (j === i ? { ...x, harness: e.target.value } : x)) })}>
                      <option value="auto">auto</option>
                      {connectors.filter((c) => c.enabled || c.id === s.harness).map((c) => (
                        <option key={c.id} value={c.id}>{c.name}{c.enabled ? "" : " (desativado)"}</option>
                      ))}
                    </select>
                    <label className="gate-toggle">
                      <input type="checkbox" checked={s.requiresApproval} onChange={(e) => setBuilder({ ...builder, stages: builder.stages.map((x, j) => (j === i ? { ...x, requiresApproval: e.target.checked } : x)) })} />
                      Gate humano
                    </label>
                    <button type="button" className="btn-remove" aria-label="Remover etapa" disabled={builder.stages.length === 1} onClick={() => setBuilder({ ...builder, stages: builder.stages.filter((_, j) => j !== i) })}>✕</button>
                  </li>
                ))}
              </ol>
              <div className="form-row">
                <button type="button" className="btn ghost" onClick={() => setBuilder({ ...builder, stages: [...builder.stages, { name: "", harness: "auto", requiresApproval: false }] })}>+ Etapa</button>
                <button type="button" className="btn ghost" onClick={() => setBuilder(null)}>Cancelar</button>
                <button className="btn" type="submit">Salvar pipe</button>
              </div>
            </form>
          ) : (
            <div className="builder-empty">
              <p className="muted small">Monte um pipe em segundos: dê um nome, liste as etapas, escolha o harness (ou deixe em <em>auto</em>) e marque <strong>Gate humano</strong> onde você quer aprovar antes de seguir.</p>
              <p className="muted small">Pelo chat também dá: <code>{pipeChatExample(connectors)}</code></p>
              <button className="btn" onClick={() => setBuilder({ name: "", description: "", stages: [{ name: "Codar", harness: "auto", requiresApproval: false }, { name: "Revisar", harness: "auto", requiresApproval: false }] })}>+ Novo pipe</button>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
