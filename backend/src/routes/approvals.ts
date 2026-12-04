import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { Step } from "../actions/schemas.js";
import { approvalMessage, canonicalArgs, type ApprovalSigner } from "../approvals.js";
import { audit } from "../audit.js";
import type { ConnectorRegistry } from "../connectors.js";
import type { Executor } from "../executor.js";
import { evaluateStep } from "../policy.js";
import { perMinute } from "../limits.js";

const Decision = z.object({ decision: z.enum(["approve", "reject"]) }).strict();

export const approvalRoutes: FastifyPluginAsync<{ pool: Pool; registry: ConnectorRegistry; signer: ApprovalSigner; rateLimitMax: number; executor?: Executor }> = async (
  app, { pool, registry, signer, rateLimitMax, executor },
) => {
  const limit = perMinute(rateLimitMax * 6);

  // What is waiting for me? (The push notification in step 4.2 just points here.)
  app.get("/approvals", { ...perMinute(rateLimitMax * 12), onRequest: [app.authenticate] }, async (req) => {
    const { rows } = await pool.query(
      `SELECT id, pc_id, action, card_text AS card, expires_at FROM command_approvals
        WHERE user_id=$1 AND state='pending' AND expires_at > now() ORDER BY created_at DESC LIMIT 50`, [req.user.sub]);
    return { items: rows };
  });

  app.post<{ Params: { id: string } }>("/approvals/:id/decision", { ...limit, onRequest: [app.authenticate] }, async (req, reply) => {
    if (!z.string().uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: "Not found" });
    const body = Decision.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad_request" });

    const found = await pool.query(
      "SELECT * FROM command_approvals WHERE id=$1 AND user_id=$2", [req.params.id, req.user.sub]);
    const appr = found.rows[0];
    if (!appr) return reply.code(404).send({ error: "Not found" });
    if (appr.state !== "pending" || new Date(appr.expires_at) <= new Date()) return reply.code(409).send({ error: "not_pending" });
    const actor = req.user.sub;

    if (body.data.decision === "reject") {
      const r = await pool.query("UPDATE command_approvals SET state='rejected', decided_at=now() WHERE id=$1 AND state='pending' RETURNING id", [appr.id]);
      if (!r.rows[0]) return reply.code(409).send({ error: "not_pending" });
      await audit(pool, { actor, pcId: appr.pc_id, event: "approval.rejected", detail: { approvalId: appr.id, action: appr.action } });
      if (appr.task_id) void executor?.onApprovalRejected(appr.task_id);
      return { state: "rejected" };
    }

    // Approve: re-check everything NOW (the PC may have been revoked or downgraded since the card was made).
    const step = Step.safeParse({ action: appr.action, args: appr.args_json });
    const pcRow = (await pool.query("SELECT access_level, revoked_at FROM pcs WHERE id=$1 AND user_id=$2", [appr.pc_id, actor])).rows[0];
    if (!step.success || !pcRow) return reply.code(404).send({ error: "Not found" });
    const verdict = evaluateStep(step.data, { accessLevel: pcRow.access_level, revoked: !!pcRow.revoked_at });
    if (verdict.decision !== "ask") return reply.code(403).send({ error: "denied", reason: verdict.reason });
    if (!registry.isOnline(appr.pc_id)) return reply.code(409).send({ error: "pc_offline" }); // stays pending; retry while valid

    // Single winner: only one request can flip pending -> approved.
    const flip = await pool.query("UPDATE command_approvals SET state='approved', decided_at=now() WHERE id=$1 AND state='pending' AND expires_at > now() RETURNING id", [appr.id]);
    if (!flip.rows[0]) return reply.code(409).send({ error: "not_pending" });
    await audit(pool, { actor, pcId: appr.pc_id, event: "approval.approved", detail: { approvalId: appr.id, action: appr.action } });

    const stepId = randomUUID();
    const nonce = randomBytes(16).toString("hex");
    const exp = Math.floor(Date.now() / 1000) + 120; // token valid 2 minutes
    const sig = signer.sign(approvalMessage(appr.pc_id, stepId, step.data.action, canonicalArgs(step.data), nonce, exp));

    await audit(pool, { actor, pcId: appr.pc_id, event: "step.started", detail: { stepId, action: step.data.action, args: step.data.args, approvalId: appr.id } });
    const result = await registry.dispatch(appr.pc_id, stepId, step.data.action, step.data.args, 30_000, { id: appr.id, nonce, exp, sig });
    await pool.query("UPDATE command_approvals SET state='used' WHERE id=$1", [appr.id]);
    await audit(pool, { actor, pcId: appr.pc_id, event: result.ok ? "step.succeeded" : "step.failed", detail: { stepId, action: step.data.action, error: result.error } });
    if (appr.task_id) void executor?.onStepResult(appr.task_id, appr.step_idx, result); // the task carries on (or fails) from here
    return { state: "approved", stepId, ...result };
  });
};
