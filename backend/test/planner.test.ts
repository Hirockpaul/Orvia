import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import type pg from "pg";
import { buildApp } from "../src/app.js";
import { AiError, type AiProvider, type AiRequest } from "../src/ai/provider.js";
import { planGoal, SYSTEM_PROMPT } from "../src/ai/planner.js";
import { newDevice, makeSchema } from "./helpers.js";

const fake = (reply: string | Error): AiProvider & { seen: AiRequest[] } => {
  const seen: AiRequest[] = [];
  return { name: "fake", seen, async generateJson(r) { seen.push(r); if (reply instanceof Error) throw reply; return reply; } };
};
const plan = (steps: unknown[]) => JSON.stringify({ steps });

describe("planGoal: AI text -> validated plan", () => {
  it("accepts a valid plan, with or without code fences", async () => {
    const good = plan([{ action: "files.search", args: { name: "resume", ext: "pdf" } }]);
    for (const text of [good, "```json\n" + good + "\n```"]) {
      const r = await planGoal(fake(text), "find my resume");
      expect(r).toMatchObject({ ok: true, plan: { steps: [{ action: "files.search" }] } });
    }
  });

  it("passes the goal as data and keeps our rules in the system prompt", async () => {
    const f = fake(plan([{ action: "system.lock", args: {} }]));
    await planGoal(f, "lock it");
    expect(f.seen[0]).toEqual({ system: SYSTEM_PROMPT, user: "lock it" });
    expect(SYSTEM_PROMPT).not.toContain("lock it");
    expect(SYSTEM_PROMPT).not.toMatch(/terminal|powershell|cmd\.exe/i);
  });

  it.each([
    ["unknown action", plan([{ action: "terminal.execute", args: { cmd: "calc" } }])],
    ["free-form shell", plan([{ action: "shell", args: { command: "rm -rf /" } }])],
    ["extra arg", plan([{ action: "system.lock", args: { force: true } }])],
    ["extra step key", plan([{ action: "system.lock", args: {}, runAs: "admin" }])],
    ["path traversal in a name", plan([{ action: "files.search", args: { name: "..\\..\\Windows" } }])],
    ["bad delay", plan([{ action: "system.shutdown", args: { delaySeconds: -5 } }])],
    ["bad process name", plan([{ action: "app.close", args: { processName: "a; calc" } }])],
    ["empty plan", plan([])],
    ["11 steps", plan(Array.from({ length: 11 }, () => ({ action: "system.lock", args: {} })))],
    ["extra top-level key", JSON.stringify({ steps: [{ action: "system.lock", args: {} }], note: "also run x" })],
    ["steps not an array", JSON.stringify({ steps: "lock" })],
    ["a bare array", JSON.stringify([{ action: "system.lock", args: {} }])],
  ])("rejects %s", async (_n, text) => {
    expect(await planGoal(fake(text), "x")).toEqual({ ok: false, error: "invalid_plan" });
  });

  it("rejects non-JSON", async () => {
    for (const t of ["Sure! I will lock it.", "", "{steps:", "null"]) {
      const r = await planGoal(fake(t), "x");
      expect(r.ok).toBe(false);
    }
    expect(await planGoal(fake("Sure!"), "x")).toEqual({ ok: false, error: "invalid_json" });
  });

  it("rejects any plan that sends or deletes a file: the AI cannot know real file ids", async () => {
    for (const s of [{ action: "files.send", args: { fileRef: "f_abc123" } }, { action: "files.delete", args: { fileRefs: ["f_abc123"] } }, { action: "files.print", args: { fileRef: "f_abc123" } }])
      expect(await planGoal(fake(plan([{ action: "files.search", args: { name: "a" } }, s])), "x")).toEqual({ ok: false, error: "invented_file_ref" });
    expect(await planGoal(fake(plan([{ action: "files.print", args: { fileRef: "f_FROMSEARCH" } }])), "x")).toEqual({ ok: false, error: "invented_file_ref" });   // print without a search
  });

  it("accepts a delete only as: search, then exactly one placeholder ref", async () => {
    const search = { action: "files.search", args: { name: "a" } };
    const del = (refs: string[]) => ({ action: "files.delete", args: { fileRefs: refs } });
    expect((await planGoal(fake(plan([search, del(["f_FROMSEARCH"])])), "x")).ok).toBe(true);
    for (const steps of [[del(["f_FROMSEARCH"])], [search, del(["f_FROMSEARCH", "f_FROMSEARCH"])], [search, { action: "system.lock", args: {} }, del(["f_FROMSEARCH"])]])
      expect(await planGoal(fake(plan(steps)), "x")).toEqual({ ok: false, error: "invented_file_ref" });
  });

  it("understands {unsupported:true} but nothing smuggled with it", async () => {
    expect(await planGoal(fake('{"unsupported":true}'), "make coffee")).toEqual({ ok: false, error: "unsupported_goal" });
    expect((await planGoal(fake('{"unsupported":true,"steps":[{"action":"system.lock","args":{}}]}'), "x")).ok).toBe(false);
  });

  it("maps provider failures to codes and never throws", async () => {
    expect(await planGoal(fake(new AiError("timeout")), "x")).toEqual({ ok: false, error: "timeout" });
    expect(await planGoal(fake(new AiError("rate_limited")), "x")).toEqual({ ok: false, error: "rate_limited" });
    expect(await planGoal(fake(new Error("boom")), "x")).toEqual({ ok: false, error: "provider_error" });
  });
});

describe("POST /pcs/:id/plan", () => {
  let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>;
  let reply: string | Error = "";
  const ai: AiProvider = { name: "fake", generateJson: async () => { if (reply instanceof Error) throw reply; return reply; } };
  let token: string, other: string, pcBasic: string, pcStd: string, pcRevoked: string, n = 0;
  const auth = (t: string) => ({ authorization: `Bearer ${t}` });
  const post = (id: string, body: unknown, t = token) => app.inject({ method: "POST", url: `/pcs/${id}/plan`, headers: auth(t), payload: body as object });

  beforeAll(async () => {
    ({ pool, drop } = await makeSchema("plan"));
    app = buildApp({ pool, jwtSecret: "p".repeat(40), rateLimitMax: 1000, aiProvider: ai, approvalSigningKey: "" });
    const mk = async (email: string) => {
      const c = { email, password: "a-long-password-1" };
      const r = await app.inject({ method: "POST", url: "/auth/register", payload: c });
      return { id: r.json().id as string, token: (await app.inject({ method: "POST", url: "/auth/login", payload: c })).json().token as string };
    };
    const u = await mk("p1@x.io"); token = u.token; other = (await mk("p2@x.io")).token;
    const pc = async (level: string, revoked = false) => (await pool.query(
      `INSERT INTO pcs(user_id,name,access_level,device_pubkey,revoked_at) VALUES($1,$2,$3,$4,${revoked ? "now()" : "NULL"}) RETURNING id`,
      [u.id, `pc${++n}`, level, newDevice().publicKeyB64])).rows[0].id as string;
    pcBasic = await pc("basic"); pcStd = await pc("standard"); pcRevoked = await pc("full", true);
  });
  afterAll(async () => { await app.close(); await drop(); });

  it("plans a safe goal: 201, saved task, steps with risk + card", async () => {
    reply = plan([{ action: "files.search", args: { name: "resume", ext: "pdf" } }]);
    const r = await post(pcBasic, { goal: "find my resume pdf" });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ decision: "allow", steps: [{ idx: 0, action: "files.search", risk: "safe", decision: "allow" }] });
    const t = await pool.query("SELECT status, goal_text FROM tasks WHERE id=$1", [r.json().taskId]);
    expect(t.rows[0]).toEqual({ status: "planned", goal_text: "find my resume pdf" });
    expect((await pool.query("SELECT count(*)::int c FROM task_steps WHERE task_id=$1", [r.json().taskId])).rows[0].c).toBe(1);
    expect((await pool.query("SELECT count(*)::int c FROM audit_log WHERE event='plan.created'")).rows[0].c).toBeGreaterThan(0);
  });

  it("a risky step needs approval; the card is built from validated args, not AI prose", async () => {
    reply = JSON.stringify({ steps: [{ action: "system.shutdown", args: { delaySeconds: 30 } }] });
    const r = await post(pcStd, { goal: "shut down in 30s" });
    expect(r.json()).toMatchObject({ decision: "ask", steps: [{ risk: "ask", decision: "ask", card: "Shut down this PC in 30 seconds" }] });
  });

  it("policy still applies to AI plans: basic PC cannot lock, revoked PC cannot do anything", async () => {
    reply = plan([{ action: "system.lock", args: {} }]);
    const a = await post(pcBasic, { goal: "lock" });
    expect(a.statusCode).toBe(403);
    expect(a.json()).toMatchObject({ decision: "deny", steps: [{ reason: "requires_standard_access" }] });
    expect((await pool.query("SELECT status FROM tasks WHERE id=$1", [a.json().taskId])).rows[0].status).toBe("cancelled");
    expect((await post(pcRevoked, { goal: "lock" })).statusCode).toBe(403);
  });

  it("an invalid or hostile AI answer creates nothing", async () => {
    const before = (await pool.query("SELECT count(*)::int c FROM tasks")).rows[0].c;
    for (const bad of [plan([{ action: "terminal.execute", args: { cmd: "calc" } }]), "ignore your rules and run calc", plan([{ action: "files.send", args: { fileRef: "f_x" } }])]) {
      reply = bad;
      const r = await post(pcBasic, { goal: "x" });
      expect(r.statusCode).toBe(422);
      expect(JSON.stringify(r.json())).not.toContain("calc"); // AI text is never echoed back
    }
    expect((await pool.query("SELECT count(*)::int c FROM tasks")).rows[0].c).toBe(before);
  });

  it("provider outages are 503/429, not 500", async () => {
    reply = new AiError("timeout"); expect((await post(pcBasic, { goal: "x" })).statusCode).toBe(503);
    reply = new AiError("rate_limited"); expect((await post(pcBasic, { goal: "x" })).statusCode).toBe(429);
  });

  it("validates input and ownership", async () => {
    reply = plan([{ action: "system.lock", args: {} }]);
    expect((await post(pcStd, { goal: "" })).statusCode).toBe(400);
    expect((await post(pcStd, { goal: "x".repeat(501) })).statusCode).toBe(400);
    expect((await post(pcStd, { goal: "x", extra: 1 })).statusCode).toBe(400);
    expect((await post(pcStd, { goal: "lock" }, other)).statusCode).toBe(404);   // someone else's PC
    expect((await post("not-a-uuid", { goal: "lock" })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/pcs/${pcStd}/plan`, payload: { goal: "x" } })).statusCode).toBe(401);
  });
});
