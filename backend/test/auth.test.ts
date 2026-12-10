import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { migrate } from "../src/migrate.js";
import { hashPassword, verifyPassword } from "../src/password.js";
import { makeSchema } from "./helpers.js";

const url = process.env.DATABASE_URL!;
const schema = `test_${Date.now()}_auth`;
let pool: pg.Pool;
let app: ReturnType<typeof buildApp>;
const SECRET = "x".repeat(40);
const creds = { email: "Alice@Example.com", password: "correct horse battery" };

beforeAll(async () => {
  const admin = new pg.Pool({ connectionString: url });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema},public` });
  await migrate(pool);
  app = buildApp({ pool, jwtSecret: SECRET, rateLimitMax: 1000 });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  const admin = new pg.Pool({ connectionString: url });
  await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin.end();
});

const post = (u: string, payload: unknown) => app.inject({ method: "POST", url: u, payload: payload as object });

describe("password hashing", () => {
  it("verifies right and wrong passwords, salts differ", async () => {
    const a = await hashPassword("secret-password-1");
    const b = await hashPassword("secret-password-1");
    expect(a).not.toEqual(b);
    expect(await verifyPassword("secret-password-1", a)).toBe(true);
    expect(await verifyPassword("wrong-password-1", a)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });
});

describe("auth", () => {
  it("registers (email normalised) and never stores the plain password", async () => {
    const res = await post("/auth/register", creds);
    expect(res.statusCode).toBe(201);
    const { rows } = await pool.query("SELECT email, password_hash FROM users");
    expect(rows[0].email).toBe("alice@example.com");
    expect(rows[0].password_hash).not.toContain(creds.password);
  });

  it("rejects duplicate email and weak password", async () => {
    expect((await post("/auth/register", creds)).statusCode).toBe(409);
    expect((await post("/auth/register", { email: "b@c.de", password: "short" })).statusCode).toBe(400);
  });

  it("login fails the same way for wrong password and unknown email", async () => {
    const a = await post("/auth/login", { ...creds, password: "wrong password!!" });
    const b = await post("/auth/login", { email: "nobody@example.com", password: "whatever12345" });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json()).toEqual(b.json());
  });

  it("protected route rejects missing/garbage token, accepts valid one", async () => {
    expect((await app.inject({ method: "GET", url: "/me" })).statusCode).toBe(401);
    const bad = await app.inject({ method: "GET", url: "/me", headers: { authorization: "Bearer abc.def.ghi" } });
    expect(bad.statusCode).toBe(401);
    const login = await post("/auth/login", creds);
    expect(login.statusCode).toBe(200);
    const me = await app.inject({ method: "GET", url: "/me", headers: { authorization: `Bearer ${login.json().token}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().email).toBe("alice@example.com");
    expect(me.json().password_hash).toBeUndefined();
  });

  it("rejects a token signed with another secret", async () => {
    const other = buildApp({ pool, jwtSecret: "y".repeat(40) });
    await other.ready();
    const t = other.jwt.sign({ sub: "00000000-0000-0000-0000-000000000000" });
    await other.close();
    const res = await app.inject({ method: "GET", url: "/me", headers: { authorization: `Bearer ${t}` } });
    expect(res.statusCode).toBe(401);
  });

  it("audits login failures", async () => {
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM audit_log WHERE event='login.failed'");
    expect(rows[0].n).toBeGreaterThanOrEqual(2);
  });
});

describe("rate limit", () => {
  it("returns 429 after too many attempts", async () => {
    const limited = buildApp({ pool, jwtSecret: SECRET, rateLimitMax: 3 });
    await limited.ready();
    const codes: number[] = [];
    for (let i = 0; i < 5; i++)
      codes.push((await limited.inject({ method: "POST", url: "/auth/login", payload: { email: "a@b.cd", password: "wrongwrong12" } })).statusCode);
    await limited.close();
    expect(codes).toContain(429);
  });
});

describe("closed registration (private server)", () => {
  it("PALMDECK_REGISTRATION=closed refuses sign-up with a plain reason, and sign-in still works", async () => {
    const { pool, drop } = await makeSchema("closedreg");
    const app = buildApp({ pool, jwtSecret: "r".repeat(40), rateLimitMax: 1000 });
    try {
      const creds = { email: "owner@x.io", password: "a-long-password-1" };
      expect((await app.inject({ method: "POST", url: "/auth/register", payload: creds })).statusCode).toBe(201);
      process.env.PALMDECK_REGISTRATION = "closed";
      const r = await app.inject({ method: "POST", url: "/auth/register", payload: { email: "new@x.io", password: "a-long-password-1" } });
      expect(r.statusCode).toBe(403);
      expect(r.json().reason).toBe("registration_closed");
      expect((await pool.query("SELECT 1 FROM users WHERE email='new@x.io'")).rowCount).toBe(0);
      expect((await app.inject({ method: "POST", url: "/auth/login", payload: creds })).statusCode).toBe(200);
    } finally { delete process.env.PALMDECK_REGISTRATION; await app.close(); await drop(); }
  });
});
