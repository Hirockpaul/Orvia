import type { TaskStatus, TaskSummary } from "../api/types";
import { isUuid } from "../approvals/model";

const STATUSES: readonly TaskStatus[] = ["planned", "running", "awaiting_approval", "done", "failed", "cancelled"];

export function parseTasks(raw: unknown): TaskSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    if (!r || typeof r !== "object") return [];
    const { id, pc_id, goal, status, created_at, first_action } = r as Record<string, unknown>;
    const at = typeof created_at === "string" ? Date.parse(created_at) : NaN;
    if (!isUuid(id) || !isUuid(pc_id) || typeof goal !== "string" || !STATUSES.includes(status as TaskStatus) || Number.isNaN(at)) return [];
    const firstAction = typeof first_action === "string" && /^[a-z]+\.[a-z]+$/.test(first_action) ? first_action : null;   // only a plain action name
    return [{ id, pcId: pc_id, goal: goal.slice(0, 200), status: status as TaskStatus, createdAt: at, firstAction }];
  });
}

/** A task the owner may still want to stop. "planned" hasn't started, so it isn't one. */
export const isActive = (t: Pick<TaskSummary, "status">) => t.status === "running" || t.status === "awaiting_approval";
export const activeTasks = (list: TaskSummary[]) => list.filter(isActive);

export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const statusTone = (s: TaskStatus): "ok" | "warn" | "bad" | "dim" =>
  s === "done" ? "ok" : s === "failed" ? "bad" : s === "running" || s === "awaiting_approval" ? "warn" : "dim";

/** Where a tapped notification should go. Notification data is untrusted: only known types and well-formed ids pass. */
export type TapRoute = { screen: "approvals"; approvalId: string } | { screen: "history" };
export function tapRoute(data: unknown): TapRoute | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.type === "approval") return isUuid(d.approvalId) ? { screen: "approvals", approvalId: d.approvalId } : null;
  if (d.type === "download_finished" || d.type === "watch_timeout") return { screen: "history" };
  return null;
}
