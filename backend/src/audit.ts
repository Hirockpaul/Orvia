import type { Pool } from "pg";
import type { Plan } from "./actions/schemas.js";
import type { PlanVerdict } from "./policy.js";

export const AUDIT_EVENTS = [
  "user.registered", "user.deleted", "login.ok", "login.failed",
  "pc.pairing_started", "pairing.claimed", "pairing.claim_failed", "pc.paired", "pc.pairing_denied", "pc.revoked",
  "plan.created", "plan.denied",
  "approval.requested", "approval.approved", "approval.rejected", "approval.expired",
  "step.started", "step.succeeded", "step.failed",
  "task.stopped", "task.interrupted",
  "connector.online", "connector.offline", "watch.download_finished", "watch.timed_out", "push.sent", "push.failed", "ai.connected", "ai.disconnected", "auth.refresh_reuse", "logout",
  "command.denied", "command.approval_required", "command.approval_requested", "transfer.uploaded", "transfer.downloaded",
] as const;
export type AuditEvent = (typeof AUDIT_EVENTS)[number];

const SECRET_KEY = /pass(word)?|token|secret|authorization|api[_-]?key|cookie|hash/i;
const MAX_STRING = 500;

// Remove secrets and cap sizes before anything reaches the log.
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (typeof value === "string") return value.length > MAX_STRING ? value.slice(0, MAX_STRING) + "…" : value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1)]),
    );
  return value;
}

export interface AuditEntry {
  actor: string; // user id, "system", "connector:<pcId>" or "anonymous"
  event: AuditEvent;
  pcId?: string | null;
  detail?: Record<string, unknown>;
}

export async function audit(db: Pick<Pool, "query">, e: AuditEntry): Promise<void> {
  await db.query("INSERT INTO audit_log(actor, pc_id, event, detail_json) VALUES ($1,$2,$3,$4)", [
    e.actor, e.pcId ?? null, e.event, JSON.stringify(redact(e.detail ?? {})),
  ]);
}

// Record a planned task and the policy verdict for each step.
export async function auditPlan(
  db: Pick<Pool, "query">,
  p: { userId: string; pcId: string; taskId: string; goal: string; plan: Plan; verdict: PlanVerdict },
) {
  await audit(db, {
    actor: p.userId, pcId: p.pcId,
    event: p.verdict.decision === "deny" ? "plan.denied" : "plan.created",
    detail: {
      taskId: p.taskId,
      goal: p.goal,
      decision: p.verdict.decision,
      steps: p.plan.steps.map((s, i) => ({
        action: s.action, args: s.args,
        decision: p.verdict.steps[i]?.decision, reason: p.verdict.steps[i]?.reason,
      })),
    },
  });
}
