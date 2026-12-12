import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { Step } from "./actions/schemas.js";
import { describeStep, type FileLabel } from "./approvals.js";
import { audit } from "./audit.js";
import type { CommandResult, ConnectorRegistry } from "./connectors.js";
import { evaluateStep } from "./policy.js";
import type { Notifier } from "./push/notifier.js";

/**
 * Call once at startup, before taking requests. A task that was 'running' when the server stopped lost its in-flight
 * command (the PC's reply went to the old process), so it would show "running" forever and block the Stop bar.
 * Fail it instead of resuming: resuming could repeat a step that already ran on the PC (e.g. a send or a delete).
 * Tasks waiting for approval are left alone: their state is fully in the database and the owner's decision resumes them.
 * Single-server only: with several servers, another server's live task would be failed too (set PALMDECK_MULTI_INSTANCE=1).
 */
export async function recoverInterrupted(pool: Pool): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ id: string; user_id: string; pc_id: string }>(
      "UPDATE tasks SET status='failed' WHERE status='running' RETURNING id, user_id, pc_id");
    const ids = rows.map((r) => r.id);
    if (ids.length) {
      await client.query(`UPDATE task_steps SET status='failed', result_json='{"error":"server_restarted"}'::jsonb WHERE task_id = ANY($1) AND status='running'`, [ids]);
      await client.query("UPDATE task_steps SET status='blocked' WHERE task_id = ANY($1) AND status IN ('pending','awaiting_approval')", [ids]);
    }
    await client.query("COMMIT");
    for (const r of rows) await audit(pool, { actor: r.user_id, pcId: r.pc_id, event: "task.interrupted", detail: { taskId: r.id, reason: "server_restarted" } });
    return rows.length;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

/** Placeholder the planner uses for "the file the previous files.search found". The PC makes the real ids; the AI never sees them. */
export const FROM_SEARCH = "f_FROMSEARCH";

const APPROVAL_TTL_MS = 120_000;

interface TaskRow { id: string; user_id: string; pc_id: string; status: string }
interface StepRow { idx: number; action: string; args_json: Record<string, unknown>; status: string; result_json: Record<string, unknown> | null }

/**
 * Runs a saved plan one step at a time. Every step is re-checked against policy at the moment it runs
 * (the PC may have been revoked or downgraded since planning). Risky steps pause the task until the owner approves.
 * All state lives in the database, so a restart never repeats a step.
 */
export class Executor {
  constructor(
    private readonly pool: Pool,
    private readonly registry: ConnectorRegistry,
    private readonly hasSigner: boolean,
    private readonly notifier?: Notifier,
  ) {}

  /** planned -> running (only one caller wins), then advance. */
  async start(taskId: string, userId: string): Promise<"started" | "not_found" | "not_planned"> {
    const t = (await this.pool.query("SELECT id FROM tasks WHERE id=$1 AND user_id=$2", [taskId, userId])).rows[0];
    if (!t) return "not_found";
    const flip = await this.pool.query("UPDATE tasks SET status='running' WHERE id=$1 AND status='planned' RETURNING id", [taskId]);
    if (!flip.rows[0]) return "not_planned";
    void this.advance(taskId).catch(() => this.finish(taskId, "failed"));
    return "started";
  }

  /** Owner presses Stop: nothing further runs, waiting approvals die. A command already on the PC finishes on its own. */
  async cancel(taskId: string, userId: string): Promise<boolean> {
    const r = await this.pool.query(
      "UPDATE tasks SET status='cancelled' WHERE id=$1 AND user_id=$2 AND status IN ('planned','running','awaiting_approval') RETURNING pc_id", [taskId, userId]);
    if (!r.rows[0]) return false;
    await this.pool.query("UPDATE task_steps SET status='blocked' WHERE task_id=$1 AND status IN ('pending','awaiting_approval')", [taskId]);
    await this.pool.query("UPDATE command_approvals SET state='rejected', decided_at=now() WHERE task_id=$1 AND state='pending'", [taskId]);
    await audit(this.pool, { actor: userId, pcId: r.rows[0].pc_id, event: "task.stopped", detail: { taskId } });
    return true;
  }

  /** A waiting approval ran out: the task is cancelled rather than hanging forever. */
  async sweepExpired(taskId: string) {
    const r = await this.pool.query(
      `UPDATE command_approvals SET state='rejected' WHERE task_id=$1 AND state='pending' AND expires_at <= now() RETURNING pc_id, user_id`, [taskId]);
    if (!r.rows[0]) return;
    await audit(this.pool, { actor: "system", pcId: r.rows[0].pc_id, event: "approval.expired", detail: { taskId } });
    await this.stopTask(taskId, "cancelled");
  }

  async onApprovalRejected(taskId: string) { await this.stopTask(taskId, "cancelled"); }

  /** Called after the PC answered an approved step. */
  async onStepResult(taskId: string, idx: number, result: CommandResult) {
    try {
      const ok = await this.record(taskId, idx, result);
      if (ok) await this.advance(taskId); else await this.stopTask(taskId, "failed");
    } catch { await this.finish(taskId, "failed"); }
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async advance(taskId: string): Promise<void> {
    for (;;) {
      const task = (await this.pool.query("SELECT id, user_id, pc_id, status FROM tasks WHERE id=$1", [taskId])).rows[0] as TaskRow | undefined;
      if (!task || task.status !== "running") return;                          // stopped, finished or waiting
      const steps = (await this.pool.query(
        "SELECT idx, action, args_json, status, result_json FROM task_steps WHERE task_id=$1 ORDER BY idx", [taskId])).rows as StepRow[];
      const next = steps.find((s) => s.status === "pending");
      if (!next) return void (await this.finish(taskId, "done"));

      const pc = (await this.pool.query("SELECT access_level, revoked_at FROM pcs WHERE id=$1", [task.pc_id])).rows[0];
      let args = next.args_json;
      let files: FileLabel[] | undefined;
      const fromSearch = next.action === "files.send" || next.action === "files.print" ? args.fileRef === FROM_SEARCH
        : next.action === "files.delete" ? Array.isArray(args.fileRefs) && args.fileRefs.length === 1 && args.fileRefs[0] === FROM_SEARCH : false;
      if (fromSearch) {
        const prev = steps.find((s) => s.idx === next.idx - 1);
        const items = (prev?.action === "files.search" && prev.status === "done" ? (prev.result_json as { items?: { ref?: unknown; name?: unknown; folder?: unknown; size?: unknown; modified?: unknown }[] } | null)?.items : undefined) ?? [];
        const hit = items[0];                                                   // newest match (the PC sorts by date)
        if (typeof hit?.ref !== "string") return void (await this.failStep(task, next.idx, "no_matching_file"));
        // A delete is ONE file, the one named on the approval card. Never a list.
        args = next.action === "files.send" || next.action === "files.print" ? { fileRef: hit.ref } : { fileRefs: [hit.ref] };
        if (next.action === "files.delete" || next.action === "files.print") files = [{ name: typeof hit.name === "string" ? hit.name : "a file", folder: typeof hit.folder === "string" ? hit.folder : undefined, size: typeof hit.size === "number" ? hit.size : undefined, modified: typeof hit.modified === "string" ? hit.modified : undefined }];
      }
      const step = Step.safeParse({ action: next.action, args });
      if (!step.success || !pc) return void (await this.failStep(task, next.idx, "invalid_step"));

      const verdict = evaluateStep(step.data, { accessLevel: pc.access_level, revoked: !!pc.revoked_at });
      if (verdict.decision === "deny") return void (await this.failStep(task, next.idx, verdict.reason, "blocked"));

      if (verdict.decision === "ask") {
        if (!this.hasSigner) return void (await this.failStep(task, next.idx, "approval_unavailable"));
        const card = describeStep(step.data, files);
        const ins = await this.pool.query(
          `INSERT INTO command_approvals(user_id, pc_id, action, args_json, card_text, expires_at, task_id, step_idx)
           VALUES ($1,$2,$3,$4,$5, now() + interval '2 minutes', $6, $7) RETURNING id`,
          [task.user_id, task.pc_id, step.data.action, JSON.stringify(step.data.args), card, taskId, next.idx]);
        await this.pool.query("UPDATE task_steps SET status='awaiting_approval', args_json=$3 WHERE task_id=$1 AND idx=$2", [taskId, next.idx, JSON.stringify(step.data.args)]);
        await this.pool.query("UPDATE tasks SET status='awaiting_approval' WHERE id=$1 AND status='running'", [taskId]);
        await audit(this.pool, { actor: task.user_id, pcId: task.pc_id, event: "command.approval_requested", detail: { approvalId: ins.rows[0].id, taskId, action: step.data.action, card } });
        this.notifier?.approvalNeeded(task.user_id, task.pc_id, ins.rows[0].id, card);
        setTimeout(() => void this.sweepExpired(taskId).catch(() => {}), APPROVAL_TTL_MS + 1000).unref();
        return;
      }

      // safe step: run it now
      if (!this.registry.isOnline(task.pc_id)) return void (await this.failStep(task, next.idx, "pc_offline"));
      await this.pool.query("UPDATE task_steps SET status='running', args_json=$3 WHERE task_id=$1 AND idx=$2", [taskId, next.idx, JSON.stringify(step.data.args)]);
      const stepId = randomUUID();
      await audit(this.pool, { actor: task.user_id, pcId: task.pc_id, event: "step.started", detail: { stepId, taskId, action: step.data.action, args: step.data.args } });
      const result = await this.registry.dispatch(task.pc_id, stepId, step.data.action, step.data.args);
      await audit(this.pool, { actor: task.user_id, pcId: task.pc_id, event: result.ok ? "step.succeeded" : "step.failed", detail: { stepId, taskId, action: step.data.action, error: result.error } });
      if (!(await this.record(taskId, next.idx, result))) return void (await this.stopTask(taskId, "failed"));
    }
  }

  private async record(taskId: string, idx: number, result: CommandResult): Promise<boolean> {
    await this.pool.query(
      "UPDATE task_steps SET status=$3, result_json=$4 WHERE task_id=$1 AND idx=$2",
      [taskId, idx, result.ok ? "done" : "failed", JSON.stringify(result.ok ? (result.data ?? {}) : { error: result.error ?? "failed" })]);
    if (result.ok) await this.pool.query("UPDATE tasks SET status='running' WHERE id=$1 AND status='awaiting_approval'", [taskId]);
    return result.ok;
  }

  private async failStep(task: TaskRow, idx: number, error: string, status: "failed" | "blocked" = "failed") {
    await this.pool.query("UPDATE task_steps SET status=$3, result_json=$4 WHERE task_id=$1 AND idx=$2", [task.id, idx, status, JSON.stringify({ error })]);
    await audit(this.pool, { actor: task.user_id, pcId: task.pc_id, event: "step.failed", detail: { taskId: task.id, idx, error } });
    await this.stopTask(task.id, "failed");
  }

  private async stopTask(taskId: string, status: "failed" | "cancelled") {
    await this.pool.query("UPDATE task_steps SET status='blocked' WHERE task_id=$1 AND status IN ('pending','awaiting_approval')", [taskId]);
    await this.finish(taskId, status);
  }

  private async finish(taskId: string, status: "done" | "failed" | "cancelled") {
    await this.pool.query("UPDATE tasks SET status=$2 WHERE id=$1 AND status NOT IN ('done','failed','cancelled')", [taskId, status]);
  }
}
