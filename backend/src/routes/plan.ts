import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { AiProvider } from "../ai/provider.js";
import { planGoal, type PlanResult } from "../ai/planner.js";
import { quickPlan } from "../ai/quick.js";
import { describeStep } from "../approvals.js";
import { auditPlan } from "../audit.js";
import { evaluatePlan } from "../policy.js";

const Body = z.object({ goal: z.string().trim().min(1).max(500) }).strict();

// Planning only: goal -> validated steps -> policy verdict -> saved task. Nothing is sent to the PC here.
export const planRoutes: FastifyPluginAsync<{ pool: Pool; resolveAi: (userId: string) => Promise<AiProvider | null>; rateLimitMax: number }> = async (app, { pool, resolveAi, rateLimitMax }) => {
  app.post<{ Params: { id: string } }>(
    "/pcs/:id/plan",
    { onRequest: [app.authenticate], config: { rateLimit: { max: Math.max(1, Math.floor(rateLimitMax / 2)), timeWindow: "1 minute" } } }, // AI calls cost money
    async (req, reply) => {
      if (!z.string().uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: "Not found" });
      const body = Body.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: "invalid_goal" });

      const { rows } = await pool.query("SELECT access_level, revoked_at FROM pcs WHERE id=$1 AND user_id=$2", [req.params.id, req.user.sub]);
      if (!rows[0]) return reply.code(404).send({ error: "Not found" });
      const pc = { accessLevel: rows[0].access_level, revoked: !!rows[0].revoked_at };

      const planWithUsersAi = async (userId: string, goal: string): Promise<PlanResult> => {
        const ai = await resolveAi(userId);                       // the user's own connected AI (BYOK)
        return ai ? planGoal(ai, goal) : { ok: false, error: "not_configured" };
      };
      // Cheap path first: exact simple commands need no AI call. Everything else goes to the AI (if configured).
      const quick = quickPlan(body.data.goal);
      const source = quick ? "quick" : "ai";
      const result: PlanResult = quick ? { ok: true, plan: quick } : await planWithUsersAi(req.user.sub, body.data.goal);
      if (!result.ok) {
        const status = result.error === "rate_limited" ? 429 : result.error === "timeout" || result.error === "provider_error" || result.error === "not_configured" ? 503 : 422;
        return reply.code(status).send({ error: "plan_failed", reason: result.error });
      }

      const verdict = evaluatePlan(result.plan, pc);
      const taskId = (await pool.query(
        "INSERT INTO tasks(user_id, pc_id, goal_text, status) VALUES ($1,$2,$3,$4) RETURNING id",
        [req.user.sub, req.params.id, body.data.goal, verdict.decision === "deny" ? "cancelled" : "planned"])).rows[0].id as string;
      for (const [i, s] of result.plan.steps.entries()) {
        const v = verdict.steps[i]!;
        await pool.query(
          "INSERT INTO task_steps(task_id, idx, action, args_json, risk, status) VALUES ($1,$2,$3,$4,$5,$6)",
          [taskId, i, s.action, JSON.stringify(s.args), v.risk, v.decision === "deny" ? "blocked" : "pending"]);
      }
      await auditPlan(pool, { userId: req.user.sub, pcId: req.params.id, taskId, goal: body.data.goal, plan: result.plan, verdict });

      return reply.code(verdict.decision === "deny" ? 403 : 201).send({
        taskId,
        source,
        decision: verdict.decision,
        // Cards come from the validated args, never from AI-written text (AGENTS.md rule 5).
        steps: result.plan.steps.map((s, i) => ({ idx: i, action: s.action, args: s.args, risk: verdict.steps[i]!.risk, decision: verdict.steps[i]!.decision, reason: verdict.steps[i]!.reason, card: describeStep(s) })),
      });
    },
  );
};
