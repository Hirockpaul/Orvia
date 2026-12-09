export interface Tokens { token: string; refreshToken: string }

export interface Pc {
  id: string; name: string; access_level: "basic" | "standard" | "full";
  last_seen: string | null; revoked_at: string | null; online: boolean;
}

export type ProviderKind = "gemini" | "anthropic" | "openai";

export interface Preset {
  id: string; label: string; provider: ProviderKind; baseUrl?: string;
  suggestedModel: string; keyUrl: string; freeTier: boolean; note?: string;
}

export type AiStatus =
  | { connected: false }
  | { connected: true; provider: ProviderKind; model: string; baseUrl: string | null; keyHint: string };

export interface AiSettingsInput { provider: ProviderKind; model: string; baseUrl?: string; apiKey?: string }

export type Decision = "allow" | "ask" | "deny";
export type Risk = "safe" | "ask" | "never";

export interface PlanStep {
  idx: number; action: string; args: Record<string, unknown>;
  risk: Risk; decision: Decision; reason: string; card: string;
}
export interface PlanResponse { taskId: string; source: "quick" | "ai"; decision: Decision; steps: PlanStep[] }

export type TaskStatus = "planned" | "running" | "awaiting_approval" | "done" | "failed" | "cancelled";
export type StepStatus = "pending" | "awaiting_approval" | "running" | "done" | "failed" | "blocked";
export interface TaskStep {
  idx: number; action: string; args: Record<string, unknown>; risk: Risk; status: StepStatus;
  result: Record<string, unknown> | null; approvalId: string | null;
}
export interface Task { id: string; pc_id: string; goal: string; status: TaskStatus; created_at: string; steps: TaskStep[] }

/** A pending approval as the server lists it. `card` is built by the server from validated action args. */
export interface Approval { id: string; pcId: string; action: string; card: string; expiresAt: number }

/** One row of the task history list. `goal` is the user's own words. */
export interface TaskSummary { id: string; pcId: string; goal: string; status: TaskStatus; createdAt: number; firstAction: string | null }
