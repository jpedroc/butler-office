import type { ConnectorInfo, HealthStatus, HookSyncResult } from "../connectors/types";
import type {
  BrainNote,
  BrainTree,
  ButlerChatReply,
  ButlerStatus,
  DiscoveredSession,
  HarnessDiscoveryReport,
  OfficeStatus,
  SecurityStatus,
  Workfront,
  WorkfrontBoard,
} from "../shared/types";
import type { Agent, FileConflict, Gate, Hook, InboxItem, PipeRun, PipeTemplate, Project, Session, SessionDiff, SessionHistory, Skill, UsageMetrics } from "../shared/types";

export type ConnectorView = ConnectorInfo & { health: HealthStatus };

export interface SetupRepo {
  id: string;
  name: string;
  path: string;
  stack: string[];
  branch: string;
  commits: { hash: string; date: string; subject: string }[];
  dirtyFiles: number;
  hasNote: boolean;
}
export interface SetupResult {
  brainDir: string;
  projectsDir: string;
  runners: { id: string; name: string; cliCommand: string; installed: boolean }[];
  repos: SetupRepo[];
  brain: { notes: number; sessionLogs: number; learnings: number; skills: number };
  harness?: string | null;
  mode?: "ai" | "heuristic";
  summary?: string;
  notes?: { created: string[]; skipped: string[] };
  draftSkills?: Skill[];
  recommendedAgents?: Agent[];
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !url.startsWith("/api/auth/login")) window.dispatchEvent(new Event("butler:unauthorized"));
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Erro " + res.status);
  return data;
}

export const api = {
  health: () => req<{ ok: boolean; mode: string }>("GET", "/api/health"),
  authSession: () => req<{ authenticated: boolean }>("GET", "/api/auth/session"),
  authStatus: () => req<{ authenticated: true; security: SecurityStatus }>("GET", "/api/auth/status"),
  login: (token: string) => req<{ ok: true }>("POST", "/api/auth/login", { token }),
  logout: () => req<{ ok: true }>("POST", "/api/auth/logout"),
  status: () => req<OfficeStatus>("GET", "/api/status"),
  brainTree: () => req<BrainTree>("GET", "/api/brain/tree"),
  brainNote: (path: string) => req<BrainNote>("GET", "/api/brain/note?path=" + encodeURIComponent(path)),
  butlerStatus: () => req<ButlerStatus>("GET", "/api/butler/status"),
  butlerChat: (message: string) => req<ButlerChatReply>("POST", "/api/butler/chat", { message }),
  board: () => req<WorkfrontBoard>("GET", "/api/workfronts/board"),
  createWorkfront: (b: { name: string; description?: string; repos: string[] }) => req<Workfront>("POST", "/api/workfronts", b),
  deleteWorkfront: (id: string) => req<void>("DELETE", "/api/workfronts/" + id),
  linkSession: (id: string, key: string) => req<Workfront>("POST", "/api/workfronts/" + id + "/sessions", { key }),
  unlinkSession: (id: string, key: string) => req<Workfront>("DELETE", "/api/workfronts/" + id + "/sessions/" + encodeURIComponent(key)),
  discovered: () => req<{ sessions: DiscoveredSession[] }>("GET", "/api/sessions/discovered"),
  discoveryReport: () => req<{ harnesses: HarnessDiscoveryReport[] }>("GET", "/api/harnesses/discovery-report"),
  projects: () => req<Project[]>("GET", "/api/projects"),
  createProject: (b: { name: string; description?: string; repoPath?: string }) => req<Project>("POST", "/api/projects", b),
  connectors: () => req<ConnectorView[]>("GET", "/api/connectors"),
  toggleConnector: (id: string) => req<ConnectorInfo>("POST", "/api/connectors/" + id + "/toggle"),
  addConnector: (b: Record<string, unknown>) => req<ConnectorView>("POST", "/api/connectors", b),
  removeConnector: (id: string) => req<void>("DELETE", "/api/connectors/" + id),
  delegate: (b: { projectId: string; prompt: string; capabilities?: string[]; harness?: string; focus?: string }) =>
    req<{ session: Session; route: { harness: string; reason: string } }>("POST", "/api/delegate", b),
  handoff: (b: { sessionId: string; toHarness: string; note?: string }) => req<{ session: Session }>("POST", "/api/handoff", b),
  approve: (id: string) => req<Session>("POST", "/api/sessions/" + id + "/approve"),
  stop: (id: string) => req<Session>("POST", "/api/sessions/" + id + "/stop"),
  sessionHistory: (origin: "butler" | "existing", harness: string, id: string) =>
    req<SessionHistory>("GET", "/api/history/" + encodeURIComponent(origin) + "/" + encodeURIComponent(harness) + "/" + encodeURIComponent(id)),
  chat: (b: { projectId: string; message: string }) => req<{ reply: string; session?: Session }>("POST", "/api/chat", b),
  agents: () => req<Agent[]>("GET", "/api/agents"),
  createAgent: (b: Partial<Agent>) => req<Agent>("POST", "/api/agents", b),
  toggleAgent: (id: string) => req<Agent>("POST", "/api/agents/" + id + "/toggle"),
  skills: () => req<Skill[]>("GET", "/api/skills"),
  createSkill: (b: { name: string; description?: string; body?: string }) => req<Skill>("POST", "/api/skills", b),
  skillAction: (id: string, action: "approve" | "archive" | "restore") => req<Skill>("POST", "/api/skills/" + id + "/" + action),
  hooks: () => req<Hook[]>("GET", "/api/hooks"),
  createHook: (b: Partial<Hook>) => req<Hook>("POST", "/api/hooks", b),
  toggleHook: (id: string) => req<Hook>("POST", "/api/hooks/" + id + "/toggle"),
  syncHooks: (b: { dir?: string; harnesses?: string[] }) => req<{ dir: string; results: HookSyncResult[] }>("POST", "/api/hooks/sync", b),
  gates: () => req<Gate[]>("GET", "/api/gates"),
  createGate: (b: Partial<Gate>) => req<Gate>("POST", "/api/gates", b),
  toggleGate: (id: string) => req<Gate>("POST", "/api/gates/" + id + "/toggle"),
  inbox: () => req<{ count: number; items: InboxItem[] }>("GET", "/api/inbox"),
  metrics: () => req<UsageMetrics>("GET", "/api/metrics"),
  conflicts: (projectId: string) => req<FileConflict[]>("GET", "/api/projects/" + projectId + "/conflicts"),
  sessionDiff: (id: string) => req<SessionDiff>("GET", "/api/sessions/" + id + "/diff"),
  commentSession: (id: string, b: { file?: string; line?: number; comment: string }) => req<Session>("POST", "/api/sessions/" + id + "/comment", b),
  cleanupWorktrees: () => req<{ removed: { sessionId: string; assignedPort?: number }[]; freedPorts: number[] }>("POST", "/api/worktrees/cleanup"),
  quick: (b: { projectId: string; prompt: string; harness?: string }) => req<{ mode: "quick"; agents: 1; session: Session; route: { harness: string; reason: string } }>("POST", "/api/quick", b),
  pipes: () => req<PipeTemplate[]>("GET", "/api/pipes"),
  createPipe: (b: { name: string; description?: string; stages: { name: string; harness?: string; capability?: string; requiresApproval?: boolean; instructions?: string }[] }) =>
    req<PipeTemplate>("POST", "/api/pipes", b),
  deletePipe: (id: string) => req<void>("DELETE", "/api/pipes/" + id),
  pipeRuns: () => req<PipeRun[]>("GET", "/api/pipe-runs"),
  startPipe: (b: { pipeId: string; projectId: string; title?: string }) => req<PipeRun>("POST", "/api/pipe-runs", b),
  advancePipe: (id: string) => req<PipeRun>("POST", "/api/pipe-runs/" + id + "/advance"),
  approvePipe: (id: string, comment?: string) => req<PipeRun>("POST", "/api/pipe-runs/" + id + "/approve", { comment }),
  rejectPipe: (id: string, b: { feedback: string; targetStageId?: string }) => req<PipeRun>("POST", "/api/pipe-runs/" + id + "/reject", b),
  discover: (b: { projectsDir: string; brainDir?: string }) => req<SetupResult>("POST", "/api/setup/discover", b),
  bootstrap: (b: { projectsDir: string; brainDir?: string; harness?: string }) => req<SetupResult>("POST", "/api/setup/bootstrap", b),
};
