import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { audit } from "../audit.js";
import type { ConnectorRegistry } from "../connectors.js";
import { perMinute } from "../limits.js";

export const pcRoutes: FastifyPluginAsync<{ pool: Pool; registry: ConnectorRegistry; rateLimitMax: number }> = async (app, { pool, registry, rateLimitMax }) => {
  app.get("/pcs", { ...perMinute(rateLimitMax * 12), onRequest: [app.authenticate] }, async (req) => {
    const { rows } = await pool.query(
      "SELECT id, name, access_level, last_seen, revoked_at FROM pcs WHERE user_id=$1 ORDER BY created_at", [req.user.sub]);
    return { items: rows.map((r) => ({ ...r, online: !r.revoked_at && registry.isOnline(r.id) })) };
  });

  // Revoke: effective immediately. Marks the PC revoked and drops its live connection.
  app.post<{ Params: { id: string } }>("/pcs/:id/revoke", { ...perMinute(rateLimitMax * 3), onRequest: [app.authenticate] }, async (req, reply) => {
    if (!z.string().uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: "Not found" });
    const { rows } = await pool.query(
      "UPDATE pcs SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id", [req.params.id, req.user.sub]);
    if (!rows[0]) return reply.code(404).send({ error: "Not found" });
    registry.get(req.params.id)?.close(4403, "revoked");
    await audit(pool, { actor: req.user.sub, pcId: req.params.id, event: "pc.revoked" });
    return { revoked: true };
  });
};
