/** Types shared by the server API and the web UI. */

export type HookEvent = "sessionStart" | "postToolUse" | "postToolUseFailure" | "preCompact" | "stop" | "handoff";
export const HOOK_EVENTS: HookEvent[] = ["sessionStart", "postToolUse", "postToolUseFailure", "preCompact", "stop", "handoff"];

export interface Agent {
  id: string;
  name: string;
  role: string;
  harness: string;
  capabilities: string[];
  description?: string;
  enabled: boolean;
}

export interface Hook {
  id: string;
  name: string;
  event: HookEvent;
  action: string;
  /** Optional shell command; defaults to an echo of the action. */
  command?: string;
  /** "all" or specific harness ids (e.g. ["claude", "cursor"]). */
  harnesses: "all" | string[];
  description?: string;
  enabled: boolean;
}

export type GateMode = "block" | "warn";
export type GateTrigger = "parallel_writers" | "merge_deploy" | "skill_promotion" | "secret_pii" | "custom";

export interface Gate {
  id: string;
  name: string;
  mode: GateMode;
  trigger: GateTrigger;
  description?: string;
  enabled: boolean;
}

export type SkillStatus = "draft" | "active" | "archived";

export interface Skill {
  id: string;
  name: string;
  description: string;
  status: SkillStatus;
  source?: string;
  body: string;
}

export type SessionStatus = "running" | "waiting" | "done" | "error" | "handoff";

export interface Session {
  id: string;
  projectId: string;
  harness: string;
  /** Short focus/role shown on the nameplate (Back, Front, Incidente, Obs...). */
  focus: string;
  agentId?: string;
  task: string;
  capabilities: string[];
  branch: string;
  worktree: string;
  isolated: boolean;
  status: SessionStatus;
  desk: number;
  log: string[];
  startedAt: string;
  routeReason?: string;
  /** When the session stopped running (done, error, stopped or handed off). */
  finishedAt?: string;
  /** Dev-server port of this session's isolated worktree (3001, 3002, …). */
  assignedPort?: number;
  /** .env copied into the worktree with its own PORT (and DATABASE_URL when safe). */
  envIsolated?: boolean;
  dbIsolated?: boolean;
  /** Commit the worktree branched from. */
  baseRef?: string;
  /** Worktree removed by cleanup (its port is free again). */
  worktreeCleaned?: boolean;
  /** Files this session touches (sample metadata in demo/simulation; real repos use git). */
  touchedFiles?: string[];
  /** Diff review comments sent back to the agent. */
  comments?: SessionComment[];
  /** Structured conversation turns for Butler-created sessions. */
  messages?: SessionMessage[];
}

export interface SessionMessage {
  role: "user" | "assistant" | "system";
  text: string;
  at?: string;
}

export interface SessionHistory {
  id: string;
  harness: string;
  origin: "butler" | "existing";
  title?: string;
  projectId?: string;
  projectName?: string;
  status?: SessionStatus;
  startedAt?: string;
  lastActivityAt?: string;
  messages: SessionMessage[];
  source: string;
  note?: string;
}

export interface SessionComment {
  file: string;
  line?: number;
  comment: string;
  at: string;
}

/* ------------------------- Attention, conflicts, diffs, metrics ------------------------- */

export interface FileConflict {
  file: string;
  sessions: { id: string; harness: string; focus: string }[];
}

export type InboxKind = "pipe_gate" | "session_gate" | "loop_warning" | "conflict";

export interface InboxItem {
  id: string;
  kind: InboxKind;
  projectId: string;
  projectName: string;
  title: string;
  detail: string;
  harness?: string;
  runId?: string;
  stageId?: string;
  sessionId?: string;
  file?: string;
  sessionIds?: string[];
  at?: string;
}

export interface DiffLine {
  type: "add" | "del" | "ctx";
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface FileDiff {
  path: string;
  status: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
  hunks: { header: string; lines: DiffLine[] }[];
}

export interface SessionDiff {
  sessionId: string;
  mode: "git" | "sample";
  files: FileDiff[];
}

export interface HarnessUsage {
  id: string;
  name: string;
  sessions: number;
  active: number;
  estimatedTokens: number;
  durationMs: number;
  /** Share of the estimated daily budget (0–1). */
  quotaPct: number;
}

export interface PipeUsage {
  runId: string;
  title: string;
  pipeName: string;
  projectId: string;
  stagesRun: number;
  providerSwitches: number;
  estimatedTokens: number;
  durationMs: number;
  tokenTaxWarning?: string;
}

export interface SessionUsage {
  id: string;
  projectId: string;
  harness: string;
  focus: string;
  durationMs: number;
  estimatedTokens: number;
}

export interface UsageMetrics {
  totals: { sessions: number; activeSessions: number; estimatedTokens: number; durationMs: number; dailyBudgetPerHarness: number };
  harnesses: HarnessUsage[];
  pipes: PipeUsage[];
  sessions: SessionUsage[];
}

export interface Project {
  id: string;
  name: string;
  description: string;
  repoPath?: string;
  status: string;
  version: number;
  sessions: Session[];
  updatedAt: string;
}

/* ------------------------- Pipes (visual dev pipelines) ------------------------- */

export interface PipeStage {
  id: string;
  name: string;
  /** Preferred connector id, or "auto" (route by capability). */
  harness?: string;
  /** Capability routed via the Office Bus (e.g. mobile_emulator → nitro). */
  capability?: string;
  /** Human approval gate: the stage pauses in waiting_approval. */
  requiresApproval: boolean;
  /** Short summary of what the stage does. */
  instructions: string;
  /** "before" (default): approve to run the stage (e.g. deploy). "after": the stage runs, then waits for you to validate its output (e.g. the plan). */
  approvalTiming?: "before" | "after";
  /** Where a failed review/test sends the run back (e.g. "codar"). Default: previous stage. */
  onRejectStageId?: string;
}

export interface PipeTemplate {
  id: string;
  name: string;
  description: string;
  stages: PipeStage[];
  enabled: boolean;
}

export type PipeStageStatus = "pending" | "running" | "waiting_approval" | "done" | "rejected";
export type PipeRunStatus = "running" | "waiting_approval" | "done" | "rejected";

export interface PipeRunStage {
  id: string;
  name: string;
  preferredHarness?: string;
  capability?: string;
  requiresApproval: boolean;
  instructions: string;
  status: PipeStageStatus;
  /** Planned harness while pending, actual harness once delegated. */
  harness?: string;
  sessionId?: string;
  startedAt?: string;
  finishedAt?: string;
  outputSummary?: string;
  attempts: number;
  approvalTiming?: "before" | "after";
  onRejectStageId?: string;
  /** Feedback/comments injected into this stage's next delegated prompt. */
  notes?: string[];
  /** Paused by the auto-loop guard: approving accepts the stage as is. */
  guardPaused?: boolean;
}

export interface PipeHistoryEntry {
  kind: "rollback" | "comment";
  fromStageId: string;
  toStageId: string;
  by: "human" | "agent";
  feedback: string;
  at: string;
}

export interface PipeRun {
  id: string;
  pipeId: string;
  pipeName: string;
  projectId: string;
  title: string;
  status: PipeRunStatus;
  /** Index of the current stage. */
  current: number;
  stages: PipeRunStage[];
  log: string[];
  /** Rollbacks and feedback (human or agent). */
  history: PipeHistoryEntry[];
  /** Agent-triggered rollbacks allowed before pausing for a human (default 3). */
  maxAutoLoops: number;
  autoLoops: number;
  /** Visible warning (e.g. auto-loop limit reached). */
  warning?: string;
  createdAt: string;
  updatedAt: string;
}

/* ------------------------- Real office: vault, discovery, workfronts, butler ------------------------- */

export type ButlerMode = "real" | "demo";

/** How honest each harness can be about sessions it did not start. */
export type DiscoveryStatus = "supported" | "resume_only" | "blocked";

export interface DiscoverySupport {
  status: DiscoveryStatus;
  /** How sessions are listed (or why they are not). */
  method: string;
  /** e.g. "claude --resume {id}" — shown to the user, never executed by a conversation. */
  resumeCommandTemplate?: string;
  notes: string;
}

export type SessionOrigin = "existing" | "butler";
/** "observed" = only a timestamp is known; never presented as "ativa". */
export type ActivityState = "observed" | "running" | "waiting" | "finished";

export interface DiscoveredSession {
  /** Unique across harnesses: "<harness>:<id>". */
  key: string;
  id: string;
  harness: string;
  origin: SessionOrigin;
  title?: string;
  cwd?: string;
  /** Main repository root (a worktree resolves to its main checkout). */
  repoRoot?: string;
  repoName?: string;
  worktree?: boolean;
  branch?: string;
  startedAt?: string;
  lastActivityAt?: string;
  activityState: ActivityState;
  activityLabel: string;
  resumeCommand?: string;
  /** Reader that produced it (claude-jsonl, codex-rollout, export-file, butler). */
  source: string;
  projectId?: string;
}

export interface HarnessDiscoveryReport {
  harness: string;
  name: string;
  support: DiscoverySupport;
  sessionsFound: number;
  /** Directory/file read (basename only in the UI). */
  source?: string;
  error?: string;
}

export interface WorkfrontRepo {
  path: string;
  label: string;
}

export interface Workfront {
  id: string;
  name: string;
  description: string;
  repos: WorkfrontRepo[];
  /** Explicitly linked sessions ("<harness>:<id>"). */
  sessionKeys: string[];
  createdAt: string;
  updatedAt: string;
}

export type MatchedSession = DiscoveredSession & { matchReason: string };
export type UnlinkedSession = DiscoveredSession & { reason: string; candidates: string[] };

export interface WorkfrontBoard {
  mode: ButlerMode;
  fronts: Array<{ workfront: Workfront; sessions: MatchedSession[] }>;
  unlinked: UnlinkedSession[];
  generatedAt: string;
}

export type PersonaStatus =
  | { loaded: true; sourcePath: string; sha256Short: string; bytes: number; title?: string }
  | { loaded: false; reason: string; sourcePath?: string };

export interface ButlerFact {
  kind: "session" | "workfront" | "note" | "gap";
  label: string;
  sessionKey?: string;
  sessionId?: string;
  harness?: string;
  origin?: SessionOrigin;
  repo?: string;
  branch?: string;
  workfront?: string;
  lastObservedAt?: string;
}

export interface ButlerRecommendation {
  sessionKey: string;
  sessionId: string;
  harness: string;
  workfront?: string;
  reason: string;
  resumeCommand?: string;
  confidence: "alta" | "média" | "baixa";
}

export interface ButlerChatReply {
  mode: "conversation";
  readOnly: true;
  question: string;
  text: string;
  facts: ButlerFact[];
  recommendation: ButlerRecommendation | null;
  /** Always empty: a conversation never delegates, resumes or mutates a repo. */
  executed: string[];
  persona: PersonaStatus;
  harness: { id: string | null; called: boolean; reason?: string; reply?: string };
  at: string;
}

export interface OpenedNote {
  path: string;
  title: string;
  openedAt: string;
}

export interface ButlerStatus {
  persona: PersonaStatus;
  harness: { id: string | null; allowHarnessCall: boolean };
  mode: "conversation";
  readOnly: true;
  history: number;
  openedNotes: OpenedNote[];
}

export interface BrainNoteRef {
  path: string;
  title: string;
  mtimeMs: number;
  size: number;
}

export interface BrainSection {
  key: string;
  label: string;
  dir: string;
  kind: "index" | "projects" | "reflections" | "setup" | "other";
  notes: BrainNoteRef[];
}

export interface BrainTree {
  configured: boolean;
  root?: string;
  readOnly: true;
  sections: BrainSection[];
  rootNotes: BrainNoteRef[];
  totalNotes: number;
  truncated: boolean;
  blockedSymlinks: number;
  reason?: string;
}

export interface BrainNote extends BrainNoteRef {
  content: string;
  readOnly: true;
}

export interface SecurityStatus {
  bindHost: string;
  loopbackOnly: true;
  hostCheck: true;
  originCheck: true;
  auth: "token";
  tokenSource: "env" | "file" | "generated";
  authMethod?: "bearer" | "cookie";
  hookShellBlocked: true;
  autoExecution: false;
}

export interface OfficeStatus {
  mode: ButlerMode;
  demoData: boolean;
  brain: { configured: boolean; readOnly: boolean; root?: string; reason?: string };
  dataDir: string;
  security: SecurityStatus;
}

