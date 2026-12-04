import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { perMinute } from "../limits.js";
import { Step } from "../actions/schemas.js";
import { FROM_SEARCH } from "../executor.js";
import { audit } from "../audit.js";
import type { ConnectorRegistry } from "../connectors.js";
import { evaluateStep } from "../policy.js";
import type { Notifier } from "../push/notifier.js";
import { describeStep, type ApprovalSigner } from "../approvals.js";

// Interim path (step 2.4): run ONE validated action on a PC. The full task executor and approval
// queue replace this in Phase 3-4; the safety checks below stay.
export const commandRoutes: FastifyPluginAsync<{ pool: Pool; registry: ConnectorRegistry; rateLimitMax: number; signer?: ApprovalSigner; notifier?: Notifier }> = async (
  app, { pool, registry, rateLimitMax, signer, notifier },
) => {
  app.post<{ Params: { id: string } }>(
    "/pcs/:id/commands",
    { onRequest: [app.authenticate], ...perMinute(rateLimitMax * 6) },
    async (req, reply) => {
      if (!z.string().uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: "Not found" });
      const step = Step.safeParse(req.body);
      if (!step.success) return reply.code(400).send({ error: "invalid_action" });

      if (step.data.action === "files.send" && step.data.args.fileRef === FROM_SEARCH) return reply.code(400).send({ error: "invalid_action" }); // placeholder only exists inside plans
      const { rows } = await pool.query("SELECT access_level, revoked_at FROM pcs WHERE id=$1 AND user_id=$2", [req.params.id, req.user.sub]);
      if (!rows[0]) return reply.code(404).send({ error: "Not found" });

      const verdict = evaluateStep(step.data, { accessLevel: rows[0].access_level, revoked: !!rows[0].revoked_at });
      const base = { actor: req.user.sub, pcId: req.params.id };
      if (verdict.decision === "deny") {
        await audit(pool, { ...base, event: "command.denied", detail: { action: step.data.action, reason: verdict.reason } });
        return reply.code(403).send({ error: "denied", reason: verdict.reason });
      }
      if (verdict.decision === "ask") {
        if (!signer) {
          await audit(pool, { ...base, event: "command.approval_required", detail: { action: step.data.action } });
          return reply.code(409).send({ error: "approval_required" }); // approvals not configured on this server
        }
        // Create an approval card. Nothing reaches the PC until the owner taps Approve.
        const card = describeStep(step.data);
        const ins = await pool.query(
          `INSERT INTO command_approvals(user_id, pc_id, action, args_json, card_text, expires_at)
           VALUES ($1,$2,$3,$4,$5, now() + interval '2 minutes') RETURNING id, expires_at`,
          [req.user.sub, req.params.id, step.data.action, JSON.stringify(step.data.args), card]);
        await audit(pool, { ...base, event: "command.approval_requested", detail: { approvalId: ins.rows[0].id, action: step.data.action, card } });
        notifier?.approvalNeeded(req.user.sub, req.params.id, ins.rows[0].id, card);
        return reply.code(202).send({ approvalId: ins.rows[0].id, card, expiresAt: ins.rows[0].expires_at });
      }
      if (!registry.isOnline(req.params.id)) return reply.code(409).send({ error: "pc_offline" });

      const stepId = randomUUID();
      await audit(pool, { ...base, event: "step.started", detail: { stepId, action: step.data.action, args: step.data.args } });
      const result = await registry.dispatch(req.params.id, stepId, step.data.action, step.data.args);
      await audit(pool, {
        ...base,
        event: result.ok ? "step.succeeded" : "step.failed",
        detail: { stepId, action: step.data.action, error: result.error },
      });
      return { stepId, ...result };
    },
  );
};
