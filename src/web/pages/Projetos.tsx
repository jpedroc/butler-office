import { useState } from "react";
import type { Project } from "../../shared/types";
import { api, type ConnectorView } from "../api";
import { Badge, Card, STATUS_LABEL, Toggle } from "../ui";
import { SetupInteligente } from "./SetupInteligente";
import { AddConnector } from "./AddConnector";
import { UsageSummary } from "../components/UsageSummary";
import type { UsageMetrics } from "../../shared/types";

interface Props {
  projects: Project[];
  connectors: ConnectorView[];
  metrics: UsageMetrics | null;
  refresh: () => void;
  notify: (msg: string, error?: boolean) => void;
}

export function Projetos({ projects, connectors, metrics, refresh, notify }: Props) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const sessions = projects.flatMap((p) => p.sessions.filter((s) => s.status === "running" || s.status === "waiting").map((s) => ({ ...s, project: p.name })));

  const add = async () => {
    try {
      await api.createProject({ name, description, repoPath: repoPath || undefined });
      setName("");
      setDescription("");
      setRepoPath("");
      notify("Projeto criado");
      refresh();
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  const cleanup = async () => {
    try {
      const r = await api.cleanupWorktrees();
      notify(r.removed.length ? "🧹 " + r.removed.length + " worktree(s) removido(s)" + (r.freedPorts.length ? " · portas liberadas: " + r.freedPorts.map((p) => ":" + p).join(", ") : "") : "🧹 Nada para limpar: nenhum worktree encerrado");
      refresh();
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  return (
    <div className="stack">
      <UsageSummary metrics={metrics} connectors={connectors} />
      <div className="grid-2">
      <div className="stack">
        <SetupInteligente connectors={connectors} refresh={refresh} notify={notify} />
        <Card title="Projetos" icon="📁">
          <ul className="list">
            {projects.map((p) => {
              const n = p.sessions.filter((s) => s.status === "running" || s.status === "waiting").length;
              return (
                <li key={p.id} className="list-row">
                  <div>
                    <strong>{p.name}</strong>
                    <div className="muted small">{p.description || "—"}</div>
                    <div className="muted small">{p.repoPath ? "repo: " + p.repoPath : "sem repo local (worktrees simulados)"}</div>
                  </div>
                  <div className="row-right">
                    <Badge tone={n > 1 ? "purple" : n ? "green" : "neutral"}>{n} agente{n === 1 ? "" : "s"}</Badge>
                    <span className="muted small">v{p.version}</span>
                  </div>
                </li>
              );
            })}
          </ul>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <input placeholder="Nome do projeto" value={name} onChange={(e) => setName(e.target.value)} required />
            <input placeholder="Descrição (opcional)" value={description} onChange={(e) => setDescription(e.target.value)} />
            <input placeholder="Caminho do repo local (opcional)" value={repoPath} onChange={(e) => setRepoPath(e.target.value)} />
            <button className="btn" type="submit">+ Adicionar projeto</button>
          </form>
        </Card>
        <Card
          title="Sessões multi-agente & worktrees"
          icon="🌿"
          actions={
            <button className="btn small" onClick={() => void cleanup()} title="Remove worktrees de sessões encerradas (branches ficam) e libera as portas">
              🧹 Limpar worktrees encerrados
            </button>
          }
        >
          <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Projeto</th><th>Sessão</th><th>Branch / worktree</th><th>Status</th></tr>
            </thead>
            <tbody>
              {sessions.map((s) => {
                const st = STATUS_LABEL[s.status] ?? { text: s.status, tone: "neutral" as const };
                return (
                  <tr key={s.id}>
                    <td>{s.project}</td>
                    <td><span className="focus">{s.focus}</span> <span className="muted small">{s.harness}</span></td>
                    <td>
                      <code>{s.branch}</code>
                      {s.isolated && <> <Badge tone="purple">isolado</Badge></>}
                      {s.assignedPort && <> <span className="port-badge" title="Porta do dev server deste worktree">:{s.assignedPort}</span></>}
                      {s.envIsolated && <> <span className="env-badge" title={s.dbIsolated ? "PORT e DATABASE_URL próprios" : "PORT próprio"}>.env isolado</span></>}
                      <div className="muted small mono">{s.worktree}</div>
                    </td>
                    <td><Badge tone={st.tone}>{st.text}</Badge></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          <p className="muted small">Cada worktree paralelo ganha porta própria (a partir de :3001) e, em repo local, uma cópia do <code>.env</code> (ignorado pelo git) com <code>PORT</code> e banco local isolados.</p>
        </Card>
      </div>
      <Card title="Conectores de harness (plugáveis)" icon="🔌">
        <ul className="list">
          {connectors.map((c) => (
            <li key={c.id} className={"list-row connector" + (c.enabled ? "" : " disabled")}>
              <span className="avatar-dot big" style={{ background: c.avatar.body }}>{c.avatar.glyph}</span>
              <div className="grow">
                <div className="row-title">
                  <strong>{c.name}</strong>
                  <Badge tone={c.health.mode === "cli" ? "green" : "yellow"}>{c.health.mode === "cli" ? "CLI instalado" : "simulação"}</Badge>
                  {c.custom && <Badge tone="blue">sem código · {c.avatar.badge}</Badge>}
                  {c.custom && c.origin !== "config" && (
                    <button
                      type="button"
                      className="btn-remove"
                      title={"Remover " + c.name}
                      onClick={async () => {
                        if (!window.confirm("Remover o conector " + c.name + "?")) return;
                        try {
                          await api.removeConnector(c.id);
                          notify("Conector removido");
                          refresh();
                        } catch (e) {
                          notify((e as Error).message, true);
                        }
                      }}
                    >
                      ✕ Remover
                    </button>
                  )}
                </div>
                <code className="small">$ {c.cliCommand}</code>
                <div className="chips">
                  {c.capabilities.map((cap) => (
                    <span key={cap} className={"chip" + (c.exclusiveCapabilities.includes(cap) ? " exclusive" : "")}>
                      {c.exclusiveCapabilities.includes(cap) ? "🔒 " : ""}
                      {cap}
                    </span>
                  ))}
                </div>
                {c.exclusiveCapabilities.length > 0 && <div className="muted small">Roteamento exclusivo: {c.exclusiveCapabilities.join(", ")} → {c.id}</div>}
                <div className="muted small">🪝 hooks: {c.hookFile ? <><Badge tone="green">nativo</Badge> <code>{c.hookFile}</code> ({c.nativeHookEvents.join(", ")}) + wrapper p/ o resto</> : <Badge tone="yellow">wrapper Butler</Badge>}</div>
              </div>
              <Toggle
                on={c.enabled}
                label={"Ativar " + c.name}
                onChange={async () => {
                  try {
                    await api.toggleConnector(c.id);
                    refresh();
                  } catch (e) {
                    notify((e as Error).message, true);
                  }
                }}
              />
            </li>
          ))}
        </ul>
        <AddConnector connectors={connectors} refresh={refresh} notify={notify} />
      </Card>
      </div>
    </div>
  );
}
