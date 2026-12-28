import { useState } from "react";
import { api } from "../api";

/** Token login: the token is printed once in the server terminal (or set in BUTLER_AUTH_TOKEN). */
export function LoginScreen({ onLogin }: { onLogin: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!token.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.login(token.trim());
      setToken("");
      onLogin();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="login-wrap">
      <form
        className="card login-card"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="login-logo">🎩</div>
        <h1>Butler Office</h1>
        <p className="muted small">Acesso local protegido por token. Ele aparece uma vez no terminal ao iniciar o servidor (ou vem de <code>BUTLER_AUTH_TOKEN</code>).</p>
        <label className="fb-label" htmlFor="token">Token de acesso</label>
        <input id="token" type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="cole o token aqui" autoFocus />
        {error && <p className="login-error">⛔ {error}</p>}
        <button className="btn" type="submit" disabled={busy || !token.trim()}>
          {busy ? "Entrando…" : "🔓 Entrar"}
        </button>
        <p className="muted small login-foot">🔒 Só 127.0.0.1 · Host/Origin validados · cookie HttpOnly</p>
      </form>
    </div>
  );
}
