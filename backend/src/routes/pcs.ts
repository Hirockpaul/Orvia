import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import type { ConnectorRegistry } from "../connectors.js";

export const pcRoutes: FastifyPluginAsync<{ pool: Pool; registry: ConnectorRegistry }> = async (app, { pool, registry }) => {
  app.get("/pcs", { onRequest: [app.authenticate] }, async (req) => {
    const { rows } = await pool.query(
      "SELECT id, name, access_level, last_seen, revoked_at FROM pcs WHERE user_id=$1 ORDER BY created_at", [req.user.sub]);
    return { items: rows.map((r) => ({ ...r, online: !r.revoked_at && registry.isOnline(r.id) })) };
  });
};
