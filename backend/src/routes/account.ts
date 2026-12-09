import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { audit } from "../audit.js";
import type { ConnectorRegistry } from "../connectors.js";
import { perMinute } from "../limits.js";
import { hashPassword, verifyPassword } from "../password.js";

const Body = z.object({ password: z.string().min(1).max(128) }).strict();
const DUMMY_HASH = await hashPassword("dummy-password-for-timing");

/**
 * Delete my account (Play Store requirement, and the user's right). Needs the password again, so a stolen phone with an
 * open session cannot do it. Removes every row that belongs to the account (database cascades from users), blanks the
 * account's audit entries (see migration 010: the rows stay, the details go), and disconnects the account's PCs at once.
 */
export const accountRoutes: FastifyPluginAsync<{ pool: Pool; registry: ConnectorRegistry; rateLimitMax: number }> = async (app, { pool, registry, rateLimitMax }) => {
  app.delete("/me", { ...perMinute(Math.max(3, Math.floor(rateLimitMax / 2))), onRequest: [app.authenticate] }, async (req, reply) => {
    const body = Body.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "password_required" });
    const userId = req.user.sub;

    const { rows: users } = await pool.query<{ email: string; password_hash: string }>("SELECT email, password_hash FROM users WHERE id=$1", [userId]);
    const ok = await verifyPassword(body.data.password, users[0]?.password_hash ?? DUMMY_HASH);
    if (!users[0] || !ok) return reply.code(403).send({ error: "wrong_password", reason: "wrong_password" });
    const email = users[0].email;

    const client = await pool.connect();
    let pcIds: string[] = [];
    try {
      await client.query("BEGIN");
      pcIds = (await client.query<{ id: string }>("SELECT id FROM pcs WHERE user_id=$1", [userId])).rows.map((r) => r.id);
      const ids = [userId, ...pcIds];
      // Only for this transaction: lets the audit trigger blank these rows (and nothing else).
      await client.query("SELECT set_config('orvia.erase_ids', $1, true), set_config('orvia.erase_email', $2, true)", [ids.join(","), email]);
      await client.query(
        `UPDATE audit_log SET actor='deleted', detail_json='{}'::jsonb, pc_id=NULL
          WHERE actor = ANY($1) OR pc_id = ANY($2::uuid[]) OR actor = ANY($3) OR detail_json->>'email' = $4`,
        [ids, pcIds, pcIds.map((id) => `connector:${id}`), email]);
      await client.query("DELETE FROM users WHERE id=$1", [userId]); // cascades: PCs, tasks, steps, approvals, files, push, AI key, sessions
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
    for (const id of pcIds) registry.get(id)?.close(4403, "account deleted");
    await audit(pool, { actor: "system", event: "user.deleted", detail: {} }); // no id, no email: the account is gone
    return reply.code(204).send();
  });
};
