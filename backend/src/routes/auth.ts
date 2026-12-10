import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { perMinute } from "../limits.js";
import { audit } from "../audit.js";
import { hashPassword, verifyPassword } from "../password.js";
import type { GoogleVerifier } from "../google.js";

const REFRESH_DAYS = 30;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const RefreshBody = z.object({ refreshToken: z.string().min(40).max(100) }).strict();

const Creds = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(10).max(128),
});

// Valid hash of a random password: lets login take equal time for unknown emails.
const DUMMY_HASH = await hashPassword("dummy-password-for-timing");

export const authRoutes: FastifyPluginAsync<{ pool: Pool; rateLimitMax: number; googleVerifier?: GoogleVerifier }> = async (app, { pool, rateLimitMax, googleVerifier }) => {
  const limit = { config: { rateLimit: { max: rateLimitMax, timeWindow: "1 minute" } } };

  async function issue(userId: string, familyId = randomUUID()) {
    const refreshToken = randomBytes(32).toString("base64url");
    await pool.query(
      "INSERT INTO refresh_tokens(user_id, family_id, token_hash, expires_at) VALUES ($1,$2,$3, now() + make_interval(days => $4))",
      [userId, familyId, sha(refreshToken), REFRESH_DAYS]);
    return { token: app.jwt.sign({ sub: userId }), refreshToken };
  }

  app.post("/auth/register", limit, async (req, reply) => {
    // A private server (one owner, a few friends) closes sign-up after the accounts exist: nobody else can create an account,
    // upload files through it, or probe which emails are registered.
    if (process.env.PALMDECK_REGISTRATION === "closed") return reply.code(403).send({ error: "Registration is closed on this server", reason: "registration_closed" });
    const parsed = Creds.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid email or password (min 10 chars)" });
    const { email, password } = parsed.data;
    const hash = await hashPassword(password);
    try {
      const { rows } = await pool.query(
        "INSERT INTO users(email, password_hash) VALUES ($1,$2) RETURNING id", [email, hash]);
      await audit(pool, { actor: rows[0].id, event: "user.registered" });
      return reply.code(201).send({ id: rows[0].id });
    } catch (e) {
      if ((e as { code?: string }).code === "23505") return reply.code(409).send({ error: "Email already registered" });
      throw e;
    }
  });

  app.post("/auth/login", limit, async (req, reply) => {
    const parsed = Creds.safeParse(req.body);
    if (!parsed.success) return reply.code(401).send({ error: "Invalid credentials" });
    const { email, password } = parsed.data;
    const { rows } = await pool.query("SELECT id, password_hash FROM users WHERE email=$1", [email]);
    const user = rows[0];
    const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok) {
      await audit(pool, { actor: "anonymous", event: "login.failed", detail: { email } });
      return reply.code(401).send({ error: "Invalid credentials" });
    }
    await audit(pool, { actor: user.id, event: "login.ok" });
    return issue(user.id);
  });

  // "Continue with Google". The phone sends Google's signed ID token; we trust only what verifies, and link by the verified email.
  // An unknown email gets an account only while sign-up is open, so a closed server cannot be joined through Google either.
  app.post("/auth/google", limit, async (req, reply) => {
    if (!googleVerifier) return reply.code(404).send({ error: "Google login is not set up on this server", reason: "google_off" });
    const b = z.object({ idToken: z.string().min(20).max(4096) }).strict().safeParse(req.body);
    const who = b.success ? await googleVerifier(b.data.idToken) : null;
    if (!who) {
      await audit(pool, { actor: "anonymous", event: "login.failed", detail: { via: "google" } });
      return reply.code(401).send({ error: "Google sign-in failed" });
    }
    let user = (await pool.query("SELECT id FROM users WHERE email=$1", [who.email])).rows[0];
    if (!user) {
      if (process.env.PALMDECK_REGISTRATION === "closed") {
        await audit(pool, { actor: "anonymous", event: "login.failed", detail: { via: "google", why: "no_account" } });
        return reply.code(403).send({ error: "No account for this Google email, and sign-up is closed", reason: "registration_closed" });
      }
      // The password column is required; fill it with the hash of a random secret nobody knows, so this account is Google-only.
      user = (await pool.query("INSERT INTO users(email, password_hash) VALUES ($1,$2) RETURNING id",
        [who.email, await hashPassword(randomBytes(32).toString("base64url"))])).rows[0];
      await audit(pool, { actor: user.id, event: "user.registered", detail: { via: "google" } });
    }
    await audit(pool, { actor: user.id, event: "login.ok", detail: { via: "google" } });
    return issue(user.id);
  });

  // Swap a refresh token for a new pair. One use only; a replayed token kills the whole session family.
  app.post("/auth/refresh", limit, async (req, reply) => {
    const b = RefreshBody.safeParse(req.body);
    if (!b.success) return reply.code(401).send({ error: "Invalid session" });
    const hash = sha(b.data.refreshToken);
    const claimed = await pool.query(
      `UPDATE refresh_tokens SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
       RETURNING user_id, family_id`, [hash]);
    if (!claimed.rows[0]) {
      const old = (await pool.query("SELECT user_id, family_id, used_at, revoked_at FROM refresh_tokens WHERE token_hash=$1", [hash])).rows[0];
      if (old?.used_at && !old.revoked_at) {                 // a rotated token came back: someone copied it
        await pool.query("UPDATE refresh_tokens SET revoked_at=now() WHERE family_id=$1 AND revoked_at IS NULL", [old.family_id]);
        await audit(pool, { actor: old.user_id, event: "auth.refresh_reuse", detail: {} });
      }
      return reply.code(401).send({ error: "Invalid session" });
    }
    return issue(claimed.rows[0].user_id, claimed.rows[0].family_id);
  });

  app.post("/auth/logout", limit, async (req, reply) => {
    const b = RefreshBody.safeParse(req.body);
    if (b.success) {
      const r = await pool.query(
        `UPDATE refresh_tokens SET revoked_at=now() WHERE revoked_at IS NULL AND family_id=(SELECT family_id FROM refresh_tokens WHERE token_hash=$1) RETURNING user_id`, [sha(b.data.refreshToken)]);
      if (r.rows[0]) await audit(pool, { actor: r.rows[0].user_id, event: "logout", detail: {} });
    }
    return reply.code(204).send();                           // same answer whether or not the token was valid
  });

  app.get("/me", { ...perMinute(rateLimitMax * 12), onRequest: [app.authenticate] }, async (req) => {
    const { rows } = await pool.query("SELECT id, email, created_at FROM users WHERE id=$1", [req.user.sub]);
    return rows[0];
  });
};
