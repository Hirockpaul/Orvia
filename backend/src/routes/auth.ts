import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { audit } from "../audit.js";
import { hashPassword, verifyPassword } from "../password.js";

const Creds = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(10).max(128),
});

// Valid hash of a random password: lets login take equal time for unknown emails.
const DUMMY_HASH = await hashPassword("dummy-password-for-timing");

export const authRoutes: FastifyPluginAsync<{ pool: Pool; rateLimitMax: number }> = async (app, { pool, rateLimitMax }) => {
  const limit = { config: { rateLimit: { max: rateLimitMax, timeWindow: "1 minute" } } };

  app.post("/auth/register", limit, async (req, reply) => {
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
    return { token: app.jwt.sign({ sub: user.id }) };
  });

  app.get("/me", { onRequest: [app.authenticate] }, async (req) => {
    const { rows } = await pool.query("SELECT id, email, created_at FROM users WHERE id=$1", [req.user.sub]);
    return rows[0];
  });
};
