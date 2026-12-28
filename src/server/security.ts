import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { NextFunction, Request, Response } from "express";
import { ValidationError } from "./store.js";

/* ------------------------------------------------------------------------- */
/* Loopback-only bind                                                         */
/* ------------------------------------------------------------------------- */

/** The only hosts Butler Office binds to and accepts in Host/Origin headers. */
export const LOOPBACK_HOSTS = ["127.0.0.1", "::1", "localhost"] as const;

export const isLoopbackHost = (host: string): boolean => (LOOPBACK_HOSTS as readonly string[]).includes(host.trim().toLowerCase().replace(/^\[|\]$/g, ""));

/** Throws for 0.0.0.0, LAN/public IPs or any hostname other than loopback. */
export function assertLoopbackBind(host: string): void {
  if (!isLoopbackHost(host)) {
    throw new Error("host recusado: " + JSON.stringify(host) + ". O Butler Office só escuta em loopback (127.0.0.1, ::1 ou localhost) — sem 0.0.0.0, IP de rede ou túnel.");
  }
}

/* ------------------------------------------------------------------------- */
/* Host (DNS rebinding) and Origin (CSRF) validation                         */
/* ------------------------------------------------------------------------- */

function splitHostHeader(value: string): { host: string; port?: string } | null {
  const v = value.trim().toLowerCase();
  if (!v) return null;
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(v);
  if (v6) return { host: v6[1]!, port: v6[2] };
  const m = /^([^:]+)(?::(\d+))?$/.exec(v);
  return m ? { host: m[1]!, port: m[2] } : null;
}

/** Host header must name a loopback host (and the configured port, when known). */
export function isAllowedHostHeader(value: string | undefined, port?: number): boolean {
  if (!value) return false;
  const h = splitHostHeader(value);
  if (!h || !isLoopbackHost(h.host)) return false;
  if (port !== undefined && h.port !== undefined && Number(h.port) !== port) return false;
  return true;
}

/** No Origin (same-origin navigation, curl, MCP clients) is fine; otherwise it must be http://<loopback>:<same port>. */
export function isAllowedOrigin(origin: string | undefined, hostHeader: string | undefined): boolean {
  if (origin === undefined) return true;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false; // includes the literal "null" origin (sandboxed iframes, file://)
  }
  if (u.protocol !== "http:" || !isLoopbackHost(u.hostname)) return false;
  const h = hostHeader ? splitHostHeader(hostHeader) : null;
  if (!h) return false;
  const originPort = u.port || "80";
  return originPort === (h.port ?? "80");
}

/* ------------------------------------------------------------------------- */
/* Local auth token + HttpOnly session cookie                                 */
/* ------------------------------------------------------------------------- */

export interface AuthToken {
  token: string;
  source: "env" | "file" | "generated";
  file?: string;
}

/** BUTLER_AUTH_TOKEN wins; otherwise <dataDir>/auth.token (0600), generated on first run. */
export function loadOrCreateToken(dataDir: string, envToken = process.env.BUTLER_AUTH_TOKEN): AuthToken {
  if (envToken && envToken.trim()) {
    if (envToken.trim().length < 16) throw new Error("BUTLER_AUTH_TOKEN precisa de pelo menos 16 caracteres");
    return { token: envToken.trim(), source: "env" };
  }
  const file = path.join(dataDir, "auth.token");
  if (existsSync(file)) {
    const token = readFileSync(file, "utf8").trim();
    if (token.length >= 16) {
      if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600);
      return { token, source: "file", file };
    }
  }
  mkdirSync(dataDir, { recursive: true });
  const token = randomBytes(24).toString("base64url");
  writeFileSync(file, token + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);
  return { token, source: "generated", file };
}

const sha = (s: string) => createHash("sha256").update(s).digest();
/** Constant-time comparison (hashing first so lengths never leak). */
export const tokenMatches = (given: string | undefined, expected: string): boolean => !!given && timingSafeEqual(sha(given), sha(expected));

export const SESSION_COOKIE = "butler_session";

/** In-memory login sessions (a restart asks for the token again). */
export class SessionStore {
  private readonly ids = new Map<string, number>();
  constructor(private readonly ttlMs = 12 * 60 * 60 * 1000) {}
  create(): string {
    const id = randomBytes(32).toString("base64url");
    this.ids.set(id, Date.now() + this.ttlMs);
    return id;
  }
  has(id: string | undefined): boolean {
    if (!id) return false;
    const exp = this.ids.get(id);
    if (!exp) return false;
    if (exp < Date.now()) {
      this.ids.delete(id);
      return false;
    }
    return true;
  }
  delete(id: string | undefined): void {
    if (id) this.ids.delete(id);
  }
}

export function readCookie(req: Request, name: string): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export const sessionCookie = (id: string) => SESSION_COOKIE + "=" + id + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200";
export const clearSessionCookie = () => SESSION_COOKIE + "=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0";

/** Paths that answer without a token: health and the login call itself. The UI shell (static files) is outside /api. */
// GET /api/auth/session only answers { authenticated } so the login screen can load without a 401.
const PUBLIC_API = new Set(["GET /api/health", "POST /api/auth/login", "GET /api/auth/session"]);

export type AuthMethod = "bearer" | "cookie";

export interface SecurityOptions {
  token: string;
  sessions: SessionStore;
  /** Configured port; when set, Host headers naming another port are rejected. */
  port?: number;
}

/** Host + Origin checks on every request, then token/cookie auth on /api/* and /mcp. */
export function securityMiddleware(opts: SecurityOptions) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isAllowedHostHeader(req.headers.host, opts.port)) {
      res.status(403).json({ error: "Host não permitido (proteção contra DNS rebinding): use 127.0.0.1" });
      return;
    }
    if (!isAllowedOrigin(req.headers.origin, req.headers.host)) {
      res.status(403).json({ error: "Origin não permitido (proteção contra CSRF)" });
      return;
    }
    const p = req.path;
    const guarded = p === "/mcp" || p.startsWith("/mcp/") || p === "/api" || p.startsWith("/api/");
    if (!guarded || PUBLIC_API.has(req.method + " " + p)) {
      next();
      return;
    }
    const auth = req.headers.authorization;
    const bearer = auth && /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim();
    if (bearer && tokenMatches(bearer, opts.token)) {
      res.locals.authMethod = "bearer" satisfies AuthMethod;
      next();
      return;
    }
    if (opts.sessions.has(readCookie(req, SESSION_COOKIE))) {
      res.locals.authMethod = "cookie" satisfies AuthMethod;
      next();
      return;
    }
    res.status(401).json({ error: "Não autenticado: envie Authorization: Bearer <token> ou faça login" });
  };
}

/** Simple brute-force brake for POST /api/auth/login. */
export class LoginLimiter {
  private fails: number[] = [];
  constructor(private readonly max = 10, private readonly windowMs = 60_000) {}
  blocked(): boolean {
    const now = Date.now();
    this.fails = this.fails.filter((t) => now - t < this.windowMs);
    return this.fails.length >= this.max;
  }
  fail(): void {
    this.fails.push(Date.now());
  }
}

/* ------------------------------------------------------------------------- */
/* Hooks: no shell through the API / MCP                                      */
/* ------------------------------------------------------------------------- */

export class UnsafeCommandError extends ValidationError {}

/** Shell execution / chaining patterns refused in hooks created via API, MCP or chat. */
const SHELL_PATTERNS: Array<[RegExp, string]> = [
  [/;/, "';'"],
  [/\|/, "'|'"],
  [/&/, "'&' / '&&'"],
  [/\$\(/, "'$('"],
  [/\$\{/, "'${'"],
  [/`/, "crase"],
  [/[<>]/, "redirecionamento"],
  [/(^|\s)(sh|bash|zsh|fish|dash|ksh)(\s|$)/i, "shell"],
  [/\b(powershell|pwsh)\b/i, "powershell"],
  [/\bcmd(\.exe)?\s*\/[ck]\b/i, "cmd /c"],
  [/(^|\s)(rm|rmdir|del|curl|wget|nc|ncat|ssh|scp|sudo|su|chmod|chown|dd|mkfs|eval|exec|source|python3?|node|perl|ruby|php|osascript)(\s|$)/i, "comando arbitrário"],
  [/\n|\r/, "múltiplas linhas"],
];

export function findShellPattern(text: string | undefined): string | null {
  if (!text) return null;
  for (const [re, label] of SHELL_PATTERNS) if (re.test(text)) return label;
  return null;
}

/**
 * Hook "command" is optional and limited to an allowlist of package-script runs
 * (e.g. "npm test", "pnpm run lint") or a named Butler action ("notify", "run_tests").
 * "action" is a human description; both are refused if they carry shell syntax.
 */
const SAFE_COMMAND = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?[\w:.-]+(?:\s+--?[\w-]+)*|[a-z][a-z0-9_.:-]{1,48})$/;

export function assertSafeHook(input: { action?: unknown; command?: unknown }): void {
  for (const field of ["action", "command"] as const) {
    const v = input[field];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "string") throw new UnsafeCommandError(field + " deve ser texto");
    const hit = findShellPattern(v);
    if (hit) throw new UnsafeCommandError("hook recusado: " + field + " contém execução de shell (" + hit + "). Use uma ação declarativa ou um script do package.json (ex.: npm test).");
  }
  if (typeof input.command === "string" && input.command.trim() && !SAFE_COMMAND.test(input.command.trim())) {
    throw new UnsafeCommandError("hook recusado: command fora da lista permitida (npm|pnpm|yarn|bun <script> ou ação nomeada)");
  }
}

/* ------------------------------------------------------------------------- */
/* Path jail (brainDir, personaFile)                                          */
/* ------------------------------------------------------------------------- */

export class PathDeniedError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404) {
    super(message);
  }
}

/**
 * Resolves a vault-relative path and refuses traversal ("..", absolute paths, NUL)
 * with 400 and anything whose real path (after symlinks) escapes the root with 403.
 */
export function resolveInsideRoot(root: string, rel: string): string {
  if (typeof rel !== "string" || !rel.trim()) throw new PathDeniedError("path é obrigatório", 400);
  if (rel.includes("\0")) throw new PathDeniedError("path inválido", 400);
  const norm = rel.replace(/\\/g, "/");
  if (path.isAbsolute(norm) || /^[a-zA-Z]:/.test(norm)) throw new PathDeniedError("use um caminho relativo ao acervo", 400);
  if (norm.split("/").some((seg) => seg === "..")) throw new PathDeniedError("path traversal recusado", 400);
  const realRoot = realpathSync(root);
  const candidate = path.resolve(realRoot, norm);
  if (!isInside(realRoot, candidate)) throw new PathDeniedError("fora do acervo", 403);
  let real: string;
  try {
    real = realpathSync(candidate);
  } catch {
    throw new PathDeniedError("nota não encontrada", 404);
  }
  if (!isInside(realRoot, real)) throw new PathDeniedError("symlink aponta para fora do acervo", 403);
  return real;
}

export const isInside = (root: string, p: string) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
