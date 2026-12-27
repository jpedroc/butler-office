import type { ReactNode } from "react";

export function Card({ title, icon, children, actions }: { title: string; icon?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card">
      <header className="card-head">
        <h2>
          {icon && <span className="card-icon">{icon}</span>}
          {title}
        </h2>
        {actions}
      </header>
      <div className="card-body">{children}</div>
    </section>
  );
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: () => void; label: string }) {
  return (
    <button type="button" className={"toggle" + (on ? " on" : "")} onClick={onChange} aria-pressed={on} aria-label={label} title={on ? "Ativo" : "Desligado"}>
      <span className="knob" />
    </button>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "green" | "yellow" | "red" | "blue" | "purple" }) {
  return <span className={"badge " + tone}>{children}</span>;
}

export const STATUS_LABEL: Record<string, { text: string; tone: "green" | "yellow" | "red" | "blue" | "neutral" }> = {
  running: { text: "trabalhando", tone: "green" },
  waiting: { text: "aguardando aprovação", tone: "yellow" },
  done: { text: "concluído", tone: "blue" },
  error: { text: "erro", tone: "red" },
  handoff: { text: "handoff", tone: "neutral" },
};
