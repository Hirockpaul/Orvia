import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { Executor } from "../executor.js";
import { perMinute } from "../limits.js";

const id = z.string().uuid();

export const taskRoutes: FastifyPluginAsync<{ pool: Pool; executor: Executor; rateLimitMax: number }> = async (app, { pool, executor, rateLimitMax }) => {
  const limit = perMinute(rateLimitMax * 6);
  const readLimit = perMinute(rateLimitMax * 12);          // the phone polls these while a task runs

  app.get("/tasks", { ...readLimit, onRequest: [app.authenticate] }, async (req) => {
    const { rows } = await pool.query(
      "SELECT id, pc_id, goal_text AS goal, status, created_at, (SELECT s.action FROM task_steps s WHERE s.task_id=tasks.id ORDER BY s.idx LIMIT 1) AS first_action FROM tasks WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20", [req.user.sub]);
    return { items: rows };
  });

  app.get<{ Params: { id: string } }>("/tasks/:id", { ...readLimit, onRequest: [app.authenticate] }, async (req, reply) => {
    if (!id.safeParse(req.params.id).success) return reply.code(404).send({ error: "Not found" });
    await executor.sweepExpired(req.params.id);   // an unanswered approval cancels the task
    const t = (await pool.query("SELECT id, pc_id, goal_text AS goal, status, created_at FROM tasks WHERE id=$1 AND user_id=$2", [req.params.id, req.user.sub])).rows[0];
    if (!t) return reply.code(404).send({ error: "Not found" });
    const steps = (await pool.query(
      `SELECT s.idx, s.action, s.args_json AS args, s.risk, s.status, s.result_json AS result,
              (SELECT a.id FROM command_approvals a WHERE a.task_id=s.task_id AND a.step_idx=s.idx AND a.state='pending' AND a.expires_at > now() LIMIT 1) AS "approvalId"
         FROM task_steps s WHERE s.task_id=$1 ORDER BY s.idx`, [req.params.id])).rows;
    return { ...t, steps };
  });

  app.post<{ Params: { id: string } }>("/tasks/:id/run", { ...limit, onRequest: [app.authenticate] }, async (req, reply) => {
    if (!id.safeParse(req.params.id).success) return reply.code(404).send({ error: "Not found" });
    const r = await executor.start(req.params.id, req.user.sub);
    if (r === "not_found") return reply.code(404).send({ error: "Not found" });
    if (r === "not_planned") return reply.code(409).send({ error: "not_planned" });
    return reply.code(202).send({ status: "running" });
  });

  app.post<{ Params: { id: string } }>("/tasks/:id/stop", { ...limit, onRequest: [app.authenticate] }, async (req, reply) => {
    if (!id.safeParse(req.params.id).success) return reply.code(404).send({ error: "Not found" });
    if (!(await executor.cancel(req.params.id, req.user.sub))) return reply.code(409).send({ error: "not_active" });
    return { status: "cancelled" };
  });
};
