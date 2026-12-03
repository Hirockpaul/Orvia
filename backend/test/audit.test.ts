import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { migrate } from "../src/migrate.js";
import { audit, auditPlan, redact } from "../src/audit.js";
import { Plan } from "../src/actions/schemas.js";
import { evaluatePlan } from "../src/policy.js";

const url = process.env.DATABASE_URL!;
const schema = `test_${Date.now()}_audit`;
let pool: pg.Pool;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  const admin = new pg.Pool({ connectionString: url });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema},public` });
  await migrate(pool);
  app = buildApp({ pool, jwtSecret: "z".repeat(40), rateLimitMax: 1000 });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  const admin = new pg.Pool({ connectionString: url });
  await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin.end();
});

async function signup(email: string) {
  const creds = { email, password: "a-long-password-1" };
  const r = await app.inject({ method: "POST", url: "/auth/register", payload: creds });
  const l = await app.inject({ method: "POST", url: "/auth/login", payload: creds });
  return { id: r.json().id as string, token: l.json().token as string };
}
const get = (url: string, token?: string) =>
  app.inject({ method: "GET", url, headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("redact", () => {
  it("hides secret-looking keys, nested too, and caps long strings", () => {
    const out = redact({ password: "p", nested: { apiKey: "k", ok: 1 }, list: [{ token: "t" }], long: "x".repeat(900) }) as any;
    expect(out.password).toBe("[redacted]");
    expect(out.nested.apiKey).toBe("[redacted]");
    expect(out.nested.ok).toBe(1);
    expect(out.list[0].token).toBe("[redacted]");
    expect(out.long.length).toBeLessThan(600);
  });
});

describe("audit log", () => {
  it("records plans with per-step verdicts", async () => {
    const u = await signup("p@x.io");
    const pc = (await pool.query(`INSERT INTO pcs(user_id,name,access_level) VALUES($1,'vm','basic') RETURNING id`, [u.id])).rows[0].id;
    const plan = Plan.parse({ steps: [
      { action: "files.search", args: { name: "resume" } },
      { action: "files.delete", args: { fileRefs: ["f_1"] } },
    ]});
    const verdict = evaluatePlan(plan, { accessLevel: "basic", revoked: false });
    await auditPlan(pool, { userId: u.id, pcId: pc, taskId: "t1", goal: "delete stuff", plan, verdict });

    const res = await get("/audit", u.token);
    const ev = res.json().items.find((i: any) => i.event === "plan.denied");
    expect(ev).toBeTruthy();
    expect(ev.detail_json.steps[1]).toMatchObject({ action: "files.delete", decision: "deny", reason: "requires_standard_access" });
  });

  it("never stores passwords from login events", async () => {
    await app.inject({ method: "POST", url: "/auth/login", payload: { email: "nobody@x.io", password: "super-secret-pw-1" } });
    const { rows } = await pool.query("SELECT detail_json FROM audit_log WHERE event='login.failed'");
    expect(JSON.stringify(rows)).not.toContain("super-secret-pw-1");
  });

  it("requires auth", async () => {
    expect((await get("/audit")).statusCode).toBe(401);
  });

  it("users cannot see each other's events", async () => {
    const a = await signup("a1@x.io");
    const b = await signup("b1@x.io");
    const pcA = (await pool.query(`INSERT INTO pcs(user_id,name) VALUES($1,'a-pc') RETURNING id`, [a.id])).rows[0].id;
    await audit(pool, { actor: "system", pcId: pcA, event: "step.failed", detail: { why: "only-A-should-see" } });
    expect(JSON.stringify((await get("/audit", a.token)).json())).toContain("only-A-should-see");
    expect(JSON.stringify((await get("/audit", b.token)).json())).not.toContain("only-A-should-see");
  });

  it("paginates with a cursor", async () => {
    const u = await signup("pg@x.io");
    for (let i = 0; i < 5; i++) await audit(pool, { actor: u.id, event: "task.stopped", detail: { i } });
    const p1 = (await get("/audit?limit=2", u.token)).json();
    expect(p1.items).toHaveLength(2);
    const p2 = (await get(`/audit?limit=2&before=${p1.next}`, u.token)).json();
    expect(Number(p2.items[0].id)).toBeLessThan(Number(p1.items[1].id));
  });

  it("rejects bad queries", async () => {
    const u = await signup("bq@x.io");
    expect((await get("/audit?limit=9999", u.token)).statusCode).toBe(400);
    expect((await get("/audit?pcId=nope", u.token)).statusCode).toBe(400);
  });

  it("rows cannot be changed after writing", async () => {
    await expect(pool.query("DELETE FROM audit_log")).rejects.toThrow(/append-only/);
  });
});
