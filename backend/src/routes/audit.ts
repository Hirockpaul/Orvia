import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { perMinute } from "../limits.js";

const Query = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.number().int().positive().optional(), // cursor: id of last row seen
  pcId: z.string().uuid().optional(),
});

export const auditRoutes: FastifyPluginAsync<{ pool: Pool; rateLimitMax: number }> = async (app, { pool, rateLimitMax }) => {
  // A user only ever sees their own events: ones they caused, or ones on their PCs.
  app.get("/audit", { ...perMinute(rateLimitMax * 12), onRequest: [app.authenticate] }, async (req, reply) => {
    const q = Query.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: "Bad query" });
    const { limit, before, pcId } = q.data;
    const { rows } = await pool.query(
      `SELECT a.id, a.ts, a.actor, a.pc_id, a.event, a.detail_json
         FROM audit_log a
        WHERE (a.actor = $1::text OR a.pc_id IN (SELECT id FROM pcs WHERE user_id = $1::uuid))
          AND ($2::bigint IS NULL OR a.id < $2)
          AND ($3::uuid IS NULL OR a.pc_id = $3)
        ORDER BY a.id DESC LIMIT $4`,
      [req.user.sub, before ?? null, pcId ?? null, limit],
    );
    return { items: rows, next: rows.length === limit ? rows[rows.length - 1].id : null };
  });
};
