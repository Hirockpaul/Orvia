import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { perMinute } from "../limits.js";
import { audit } from "../audit.js";
import { generateCode, hashCode, isFresh, pairMessage, parsePublicKey, verifySignature } from "../deviceauth.js";

const CODE_TTL_SECONDS = 120; // phone must claim within 2 minutes
const OWNER_DECISION_SECONDS = 180; // after a claim, the owner has 3 minutes to press Allow on the PC

const Start = z.object({ publicKey: z.string().min(80).max(200), name: z.string().trim().min(1).max(64) }).strict();
const Claim = z.object({ code: z.string().min(6).max(20) }).strict();
const Signed = z.object({ ts: z.number().int(), sig: z.string().min(40).max(200) }).strict();
const Allow = Signed.extend({ accessLevel: z.enum(["basic", "standard", "full"]) }).strict();
const Id = z.string().uuid();

export const pairingRoutes: FastifyPluginAsync<{ pool: Pool; secret: string; rateLimitMax: number; serverKey?: string }> = async (
  app, { pool, secret, rateLimitMax, serverKey },
) => {
  const limit = { config: { rateLimit: { max: rateLimitMax, timeWindow: "1 minute" } } };
  const unauthorized = (reply: import("fastify").FastifyReply) => reply.code(401).send({ error: "Unauthorized" });

  // Look up a pairing and check the caller holds the PC's private key. Same 401 for unknown id and bad signature.
  async function verifyDevice(id: string, action: "poll" | "allow" | "deny", ts: number, sig: string, level = "") {
    if (!Id.safeParse(id).success || !isFresh(ts)) return null;
    const { rows } = await pool.query("SELECT * FROM pairing_codes WHERE id=$1", [id]);
    const row = rows[0];
    const key = row && parsePublicKey(row.device_pubkey);
    if (!row || !key || !verifySignature(key, pairMessage(id, action, ts, level), sig)) return null;
    return row;
  }

  // 1. PC → backend: "I want to pair." Unauthenticated, so it is rate limited.
  app.post("/pairing/start", limit, async (req, reply) => {
    const p = Start.safeParse(req.body);
    if (!p.success || !parsePublicKey(p.data.publicKey)) return reply.code(400).send({ error: "Bad request" });
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateCode();
      try {
        const { rows } = await pool.query(
          `INSERT INTO pairing_codes(code_hash, device_pubkey, pc_name, expires_at)
           VALUES ($1,$2,$3, now() + make_interval(secs => $4)) RETURNING id, expires_at`,
          [hashCode(code, secret), p.data.publicKey, p.data.name, CODE_TTL_SECONDS]);
        await audit(pool, { actor: "anonymous", event: "pc.pairing_started", detail: { pairingId: rows[0].id, name: p.data.name } });
        return reply.code(201).send({ pairingId: rows[0].id, code, expiresAt: rows[0].expires_at });
      } catch (e) {
        if ((e as { code?: string }).code !== "23505") throw e; // retry on the (rare) code collision
      }
    }
    return reply.code(503).send({ error: "Try again" });
  });

  // 2. Phone → backend: "I scanned the code." Single use: only the first valid claim wins.
  app.post("/pairing/claim", { ...limit, onRequest: [app.authenticate] }, async (req, reply) => {
    const p = Claim.safeParse(req.body);
    if (!p.success) return reply.code(404).send({ error: "Invalid or expired code" });
    const { rows } = await pool.query(
      `UPDATE pairing_codes
          SET claimed_by=$2, claimed_at=now(), expires_at = now() + make_interval(secs => $3)
        WHERE code_hash=$1 AND claimed_by IS NULL AND finished_at IS NULL AND expires_at > now()
        RETURNING id, pc_name`,
      [hashCode(p.data.code, secret), req.user.sub, OWNER_DECISION_SECONDS]);
    if (!rows[0]) {
      await audit(pool, { actor: req.user.sub, event: "pairing.claim_failed" });
      return reply.code(404).send({ error: "Invalid or expired code" }); // same answer: unknown, used or expired
    }
    await audit(pool, { actor: req.user.sub, event: "pairing.claimed", detail: { pairingId: rows[0].id } });
    return { pairingId: rows[0].id, pcName: rows[0].pc_name, message: "Now press Allow on the PC." };
  });

  // 3. PC polls (signed) to learn whether a phone claimed it.
  // The PC asks "has a phone claimed my code yet?" about once a second while a person finds their phone, so this needs far more room
  // than the one-shot routes. Every poll must still carry a valid device signature.
  app.post<{ Params: { id: string } }>("/pairing/:id/poll", perMinute(rateLimitMax * 12, { perUser: false }), async (req, reply) => {
    const b = Signed.safeParse(req.body);
    if (!b.success) return unauthorized(reply);
    const row = await verifyDevice(req.params.id, "poll", b.data.ts, b.data.sig);
    if (!row) return unauthorized(reply);
    if (row.finished_at) return { state: row.outcome };
    if (new Date(row.expires_at) <= new Date()) return { state: "expired" };
    if (!row.claimed_by) return { state: "waiting" };
    const u = await pool.query("SELECT email FROM users WHERE id=$1", [row.claimed_by]);
    const [name = "", domain = ""] = (u.rows[0]?.email as string).split("@");
    return { state: "claimed", userHint: `${name.slice(0, 2)}***@${domain}` };
  });

  // 4. PC owner decides ON THE PC. Needs the PC's private key, so a phone alone can never complete a pairing.
  app.post<{ Params: { id: string } }>("/pairing/:id/allow", limit, async (req, reply) => {
    const b = Allow.safeParse(req.body);
    if (!b.success) return unauthorized(reply);
    const row = await verifyDevice(req.params.id, "allow", b.data.ts, b.data.sig, b.data.accessLevel);
    if (!row) return unauthorized(reply);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const done = await client.query(
        `UPDATE pairing_codes SET finished_at=now(), outcome='allowed'
          WHERE id=$1 AND claimed_by IS NOT NULL AND finished_at IS NULL AND expires_at > now()
          RETURNING claimed_by, device_pubkey, pc_name`, [row.id]);
      if (!done.rows[0]) {
        await client.query("ROLLBACK");
        return reply.code(409).send({ error: "Pairing is not claimable (unclaimed, used or expired)" });
      }
      const d = done.rows[0];
      const pc = await client.query(
        "INSERT INTO pcs(user_id, name, access_level, device_pubkey) VALUES ($1,$2,$3,$4) RETURNING id",
        [d.claimed_by, d.pc_name, b.data.accessLevel, d.device_pubkey]);
      await client.query("UPDATE pairing_codes SET pc_id=$2 WHERE id=$1", [row.id, pc.rows[0].id]);
      await audit(client, { actor: d.claimed_by, pcId: pc.rows[0].id, event: "pc.paired",
        detail: { pairingId: row.id, accessLevel: b.data.accessLevel, name: d.pc_name } });
      await client.query("COMMIT");
      return { pcId: pc.rows[0].id, serverKey: serverKey ?? null }; // PC pins this key to verify approvals
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  });

  app.post<{ Params: { id: string } }>("/pairing/:id/deny", limit, async (req, reply) => {
    const b = Signed.safeParse(req.body);
    if (!b.success) return unauthorized(reply);
    const row = await verifyDevice(req.params.id, "deny", b.data.ts, b.data.sig);
    if (!row) return unauthorized(reply);
    const r = await pool.query(
      "UPDATE pairing_codes SET finished_at=now(), outcome='denied' WHERE id=$1 AND finished_at IS NULL RETURNING id", [row.id]);
    if (r.rows[0]) await audit(pool, { actor: row.claimed_by ?? "anonymous", event: "pc.pairing_denied", detail: { pairingId: row.id } });
    return { state: "denied" };
  });
};
