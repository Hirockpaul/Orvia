import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { createHash } from "node:crypto";
import { z } from "zod";
import { audit } from "../audit.js";
import { perMinute } from "../limits.js";
import type { ConnectorRegistry } from "../connectors.js";
import { isFresh, parsePublicKey, uploadMessage, verifySignature } from "../deviceauth.js";

export const MAX_TRANSFER_BYTES = 25 * 1024 * 1024;
const TTL_MINUTES = 60;

const Headers = z.object({
  "x-palmdeck-pc": z.string().uuid(),
  "x-palmdeck-step": z.string().uuid(),
  "x-palmdeck-ts": z.coerce.number().int(),
  "x-palmdeck-sig": z.string().min(40).max(200),
  "x-palmdeck-sha256": z.string().regex(/^[a-f0-9]{64}$/),
  "x-palmdeck-name": z.string().min(1).max(600),
});

export const transferRoutes: FastifyPluginAsync<{ pool: Pool; registry: ConnectorRegistry; rateLimitMax: number }> = async (
  app, { pool, registry, rateLimitMax },
) => {
  // Raw bytes only inside this plugin scope; JSON parsing elsewhere is untouched.
  await app.register(async (upload) => {
    upload.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_TRANSFER_BYTES },
      (_req, body, done) => done(null, body));

    // PC → backend. The PC must (1) sign the upload with its device key and (2) be answering a files.send
    // command that is waiting right now. A PC cannot push files nobody asked for.
    upload.post("/transfers", { bodyLimit: MAX_TRANSFER_BYTES, config: { rateLimit: { max: rateLimitMax * 6, timeWindow: "1 minute" } } },
      async (req, reply) => {
        const h = Headers.safeParse(req.headers);
        const body = req.body;
        if (!h.success || !Buffer.isBuffer(body)) return reply.code(400).send({ error: "bad_request" });
        const { "x-palmdeck-pc": pcId, "x-palmdeck-step": stepId, "x-palmdeck-ts": ts, "x-palmdeck-sig": sig, "x-palmdeck-sha256": sha } = h.data;

        const { rows } = await pool.query("SELECT user_id, device_pubkey, revoked_at FROM pcs WHERE id=$1", [pcId]);
        const key = rows[0]?.device_pubkey && parsePublicKey(rows[0].device_pubkey);
        if (!key || !isFresh(ts) || !verifySignature(key, uploadMessage(pcId, ts, stepId, sha, body.length), sig))
          return reply.code(401).send({ error: "unauthorized" });
        if (rows[0].revoked_at) return reply.code(403).send({ error: "revoked" });
        if (!registry.isPending(stepId, pcId, "files.send")) return reply.code(409).send({ error: "no_pending_request" });
        if (createHash("sha256").update(body).digest("hex") !== sha) return reply.code(400).send({ error: "hash_mismatch" });

        let name: string;
        try {
          name = decodeURIComponent(h.data["x-palmdeck-name"]);
        } catch {
          return reply.code(400).send({ error: "bad_name" });
        }
        await pool.query("DELETE FROM transfers WHERE expires_at < now()"); // lazy cleanup
        try {
          const ins = await pool.query(
            `INSERT INTO transfers(pc_id,user_id,step_id,name,size,sha256,content,expires_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(mins => $8)) RETURNING id, expires_at`,
            [pcId, rows[0].user_id, stepId, name.slice(0, 255), body.length, sha, body, TTL_MINUTES]);
          await audit(pool, { actor: `connector:${pcId}`, pcId, event: "transfer.uploaded", detail: { transferId: ins.rows[0].id, size: body.length } });
          return reply.code(201).send({ transferId: ins.rows[0].id, expiresAt: ins.rows[0].expires_at });
        } catch (e) {
          if ((e as { code?: string }).code === "23505") return reply.code(409).send({ error: "already_uploaded" });
          throw e;
        }
      });
  });

  // Phone → backend. Only the owner of the PC can download, and only until it expires.
  app.get<{ Params: { id: string } }>("/transfers/:id", { ...perMinute(rateLimitMax * 6), onRequest: [app.authenticate] }, async (req, reply) => {
    if (!z.string().uuid().safeParse(req.params.id).success) return reply.code(404).send({ error: "Not found" });
    const { rows } = await pool.query(
      "SELECT name, content, sha256, pc_id FROM transfers WHERE id=$1 AND user_id=$2 AND expires_at > now()", [req.params.id, req.user.sub]);
    if (!rows[0]) return reply.code(404).send({ error: "Not found" });
    await audit(pool, { actor: req.user.sub, pcId: rows[0].pc_id, event: "transfer.downloaded", detail: { transferId: req.params.id } });
    const safeName = rows[0].name.replace(/[^\w.\- ]/g, "_");
    return reply
      .header("content-type", "application/octet-stream") // never let the browser guess/render it
      .header("content-disposition", `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(rows[0].name)}`)
      .header("x-content-type-options", "nosniff")
      .header("x-palmdeck-sha256", rows[0].sha256)
      .send(rows[0].content);
  });
};
