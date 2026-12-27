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
