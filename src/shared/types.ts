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
  createdAt: string;
  updatedAt: string;
}
