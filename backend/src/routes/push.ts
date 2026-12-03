import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";

const Body = z.object({ token: z.string().min(20).max(4096).regex(/^[\w:.\-]+$/), platform: z.literal("android").default("android") }).strict();
const Del = z.object({ token: z.string().min(20).max(4096) }).strict();

export const pushRoutes: FastifyPluginAsync<{ pool: Pool; rateLimitMax: number }> = async (app, { pool, rateLimitMax }) => {
  const limit = { config: { rateLimit: { max: rateLimitMax * 3, timeWindow: "1 minute" } } };

  // Phone registers its FCM token. A token belongs to one user: logging in as someone else on the same phone moves it.
  app.post("/push/devices", { ...limit, onRequest: [app.authenticate] }, async (req, reply) => {
    const b = Body.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "bad_request" });
    const count = (await pool.query("SELECT count(*)::int c FROM push_devices WHERE user_id=$1 AND token<>$2", [req.user.sub, b.data.token])).rows[0].c;
    if (count >= 10) return reply.code(409).send({ error: "too_many_devices" });
    await pool.query(
      `INSERT INTO push_devices(user_id, token, platform) VALUES ($1,$2,$3)
       ON CONFLICT (token) DO UPDATE SET user_id=EXCLUDED.user_id`, [req.user.sub, b.data.token, b.data.platform]);
    return reply.code(204).send();
  });

  app.delete("/push/devices", { ...limit, onRequest: [app.authenticate] }, async (req, reply) => {
    const b = Del.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "bad_request" });
    await pool.query("DELETE FROM push_devices WHERE user_id=$1 AND token=$2", [req.user.sub, b.data.token]); // only your own
    return reply.code(204).send();
  });
};
