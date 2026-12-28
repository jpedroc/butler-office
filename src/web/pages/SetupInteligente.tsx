import { useState } from "react";
import { api, type ConnectorView, type SetupResult } from "../api";
import { Badge, Card } from "../ui";

interface Props {
  connectors: ConnectorView[];
  refresh: () => void;
  notify: (msg: string, error?: boolean) => void;
}

export function SetupInteligente({ connectors, refresh, notify }: Props) {
  const [projectsDir, setProjectsDir] = useState("");
  const [brainDir, setBrainDir] = useState("");
  const [harness, setHarness] = useState("");
  const [busy, setBusy] = useState<"" | "discover" | "bootstrap">("");
  const [result, setResult] = useState<SetupResult | null>(null);

  const go = async (kind: "discover" | "bootstrap") => {
    if (!projectsDir.trim()) return notify("Informe a pasta de projetos", true);
    setBusy(kind);
    try {
      const r = kind === "discover" ? await api.discover({ projectsDir, brainDir }) : await api.bootstrap({ projectsDir, brainDir, harness: harness && connectors.some((c) => c.enabled && c.id === harness) ? harness : undefined });
      setResult(r);
      if (kind === "bootstrap") {
        notify("Setup concluído: " + (r.notes?.created.length ?? 0) + " nota(s) criada(s), " + (r.draftSkills?.length ?? 0) + " skill(s) em rascunho");
        refresh();
      }
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy("");
    }
  };

  return (
    <Card title="Setup Inteligente" icon="✨" actions={result?.mode ? <Badge tone={result.mode === "ai" ? "green" : "yellow"}>{result.mode === "ai" ? "IA via " + result.harness : "heurístico (sem CLI)"}</Badge> : undefined}>
      <p className="muted small">Detecta runners instalados, varre seus repositórios git e pré-preenche o segundo cérebro. Só cria o que falta — nunca sobrescreve notas.</p>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void go("bootstrap");
        }}
      >
        <div className="form-row">
          <input placeholder="Pasta de projetos (ex.: ~/projetos)" value={projectsDir} onChange={(e) => setProjectsDir(e.target.value)} aria-label="Pasta de projetos" />
          <input placeholder="Pasta de dados (vazio = padrão do Butler)" value={brainDir} onChange={(e) => setBrainDir(e.target.value)} aria-label="Pasta do segundo cérebro" />
        </div>
        <div className="form-row">
          <select value={connectors.some((c) => c.enabled && c.id === harness) ? harness : ""} onChange={(e) => setHarness(e.target.value)} aria-label="Harness para IA">
            <option value="">IA: primeiro runner instalado</option>
            {connectors.filter((c) => c.enabled).map((c) => (
              <option key={c.id} value={c.id}>IA: {c.name}</option>
            ))}
          </select>
          <button type="button" className="btn ghost" onClick={() => void go("discover")} disabled={!!busy}>{busy === "discover" ? "Detectando…" : "🔍 Só detectar"}</button>
        </div>
        <button className="btn" type="submit" disabled={!!busy}>{busy === "bootstrap" ? "Trabalhando…" : "✨ Detectar e preencher com IA"}</button>
      </form>

      {result && (
        <div className="setup-result">
          <h4>Runners</h4>
          <div className="chips">
            {result.runners.map((r) => (
              <span key={r.id} className={"chip" + (r.installed ? " ok" : " off")}>{r.installed ? "✓ " : "✗ "}{r.id}</span>
            ))}
          </div>
          <h4>Repositórios ({result.repos.length})</h4>
          <table className="table">
            <thead>
              <tr><th>Repo</th><th>Stack</th><th>Último commit</th><th>Nota</th></tr>
            </thead>
            <tbody>
              {result.repos.map((r) => {
                const rel = "02-Projetos/" + r.id + ".md";
                const created = result.notes?.created.includes(rel);
                return (
                  <tr key={r.path}>
                    <td><strong>{r.name}</strong><div className="muted small mono">🌿 {r.branch}</div></td>
                    <td>{r.stack.join(", ")}</td>
                    <td className="small">{r.commits[0] ? r.commits[0].date + " — " + r.commits[0].subject : "—"}</td>
                    <td>{result.notes ? <Badge tone={created ? "green" : "neutral"}>{created ? "criada" : "mantida"}</Badge> : <Badge tone={r.hasNote ? "neutral" : "yellow"}>{r.hasNote ? "existe" : "falta"}</Badge>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {result.summary && (
            <>
              <h4>Resumo</h4>
              <p className="summary">{result.summary}</p>
            </>
          )}
          {!!result.draftSkills?.length && (
            <>
              <h4>Skills propostas (rascunho)</h4>
              <div className="chips">{result.draftSkills.map((s) => <span key={s.id} className="chip draft">📜 {s.name}</span>)}</div>
            </>
          )}
          {!!result.recommendedAgents?.length && (
            <>
              <h4>Agentes recomendados (desligados até você ativar)</h4>
              <div className="chips">{result.recommendedAgents.map((a) => <span key={a.id} className="chip harness">🤖 {a.name} · {a.harness}</span>)}</div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}
