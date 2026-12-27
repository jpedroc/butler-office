import type { UsageMetrics } from "../../shared/types";
import type { ConnectorView } from "../api";

export const fmtTokens = (n: number) => (n >= 1000 ? (n / 1000).toFixed(n >= 10_000 ? 0 : 1) + "k" : String(n));
export const fmtDuration = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? m + " min" : Math.floor(m / 60) + "h" + String(m % 60).padStart(2, "0");
};

/** Compact "Resumo de Uso": active sessions, estimated tokens/quota per harness, token-tax warnings. */
export function UsageSummary({ metrics, connectors }: { metrics: UsageMetrics | null; connectors: ConnectorView[] }) {
  if (!metrics) return null;
  const used = metrics.harnesses.filter((h) => h.sessions > 0).sort((a, b) => b.estimatedTokens - a.estimatedTokens);
  const warnings = metrics.pipes.filter((p) => p.tokenTaxWarning);
  return (
    <section className="card usage" aria-label="Resumo de Uso">
      <div className="usage-head">
        <strong>📊 Resumo de Uso</strong>
        <span className="usage-kpi"><b>{metrics.totals.activeSessions}</b> sessões ativas</span>
        <span className="usage-kpi"><b>~{fmtTokens(metrics.totals.estimatedTokens)}</b> tokens (estimado)</span>
        <span className="usage-kpi"><b>{fmtDuration(metrics.totals.durationMs)}</b> de agente</span>
        <span className="muted small">cota estimada: {fmtTokens(metrics.totals.dailyBudgetPerHarness)}/dia por harness</span>
      </div>
      <div className="usage-bars">
        {used.map((h) => {
          const c = connectors.find((x) => x.id === h.id);
          return (
            <div key={h.id} className="usage-bar" title={h.name + ": " + h.sessions + " sessões, ~" + h.estimatedTokens + " tokens"}>
              <span className="hbadge" style={{ background: c?.avatar.body ?? "#999" }}>{c?.avatar.badge ?? h.id.slice(0, 2).toUpperCase()}</span>
              <span className="usage-track"><span className="usage-fill" style={{ width: Math.max(2, Math.round(h.quotaPct * 100)) + "%", background: c?.avatar.body ?? "#999" }} /></span>
              <span className="small mono">~{fmtTokens(h.estimatedTokens)} · {Math.round(h.quotaPct * 100)}%</span>
              <span className="muted small">{h.active} ativa{h.active === 1 ? "" : "s"}</span>
            </div>
          );
        })}
      </div>
      {warnings.slice(0, 2).map((p) => (
        <div key={p.runId} className="tax-warning">
          💸 <b>{p.title}</b> · {p.pipeName}: {p.tokenTaxWarning}
        </div>
      ))}
    </section>
  );
}
