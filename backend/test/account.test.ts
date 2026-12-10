import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import type pg from "pg";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { newDevice, signWs, makeSchema } from "./helpers.js";

let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>, base: string;
const h = (t: string) => ({ authorization: `Bearer ${t}` });
const until = async (fn: () => boolean | Promise<boolean>, ms = 4000) => { for (let i = 0; i < ms / 40; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 40)); } throw new Error("timeout"); };

async function user(email: string, password = "a-long-password-1") {
  const id = (await app.inject({ method: "POST", url: "/auth/register", payload: { email, password } })).json().id as string;
  const login = (await app.inject({ method: "POST", url: "/auth/login", payload: { email, password } })).json();
  return { id, email, password, token: login.token as string, refreshToken: login.refreshToken as string };
}
async function connectPc(userId: string) {
  const dev = newDevice();
  const pcId = (await pool.query(`INSERT INTO pcs(user_id,name,access_level,device_pubkey) VALUES($1,'pc','standard',$2) RETURNING id`, [userId, dev.publicKeyB64])).rows[0].id as string;
  const s = signWs(dev.privateKey, pcId);
  const ws = new WebSocket(`ws://${base}/ws/connector?pcId=${pcId}`, { headers: { "x-palmdeck-ts": String(s.ts), "x-palmdeck-sig": s.sig } });
  await new Promise<void>((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  const closed = new Promise<number>((res) => ws.on("close", (code) => res(code)));
  return { pcId, ws, closed };
}
// Everything that belongs to a user, table by table (the cascade must reach all of them).
async function owned(userId: string, pcId: string) {
  const q = async (sql: string, args: unknown[]) => Number((await pool.query(sql, args)).rows[0].n);
  return {
    users: await q("SELECT count(*) n FROM users WHERE id=$1", [userId]),
    pcs: await q("SELECT count(*) n FROM pcs WHERE user_id=$1", [userId]),
    tasks: await q("SELECT count(*) n FROM tasks WHERE user_id=$1", [userId]),
    steps: await q("SELECT count(*) n FROM task_steps s JOIN tasks t ON t.id=s.task_id WHERE t.user_id=$1", [userId]),
    ai: await q("SELECT count(*) n FROM ai_settings WHERE user_id=$1", [userId]),
    sessions: await q("SELECT count(*) n FROM refresh_tokens WHERE user_id=$1", [userId]),
    push: await q("SELECT count(*) n FROM push_devices WHERE user_id=$1", [userId]),
    auditByUser: await q("SELECT count(*) n FROM audit_log WHERE actor=$1 OR pc_id=$2", [userId, pcId]),
  };
}

beforeAll(async () => {
  ({ pool, drop } = await makeSchema("account"));
  app = buildApp({ pool, jwtSecret: "d".repeat(40), rateLimitMax: 1000 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `127.0.0.1:${(app.server.address() as { port: number }).port}`;
});
afterAll(async () => { await app.close(); await drop(); });

describe("DELETE /me (account deletion)", () => {
  it("needs the password again; a wrong one deletes nothing", async () => {
    const u = await user("keep@x.io");
    expect((await app.inject({ method: "DELETE", url: "/me", headers: h(u.token), payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: "DELETE", url: "/me", headers: h(u.token), payload: { password: "wrong-password-xx" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: "/me", payload: { password: u.password } })).statusCode).toBe(401);
    expect((await pool.query("SELECT 1 FROM users WHERE id=$1", [u.id])).rowCount).toBe(1);
  });

  it("removes everything the account owns, blanks its audit details, cuts its PCs off, and touches no one else", async () => {
    const u = await user("gone@x.io");
    const other = await user("other@x.io");
    const { pcId, closed } = await connectPc(u.id);
    const otherPc = await connectPc(other.id);
    // Some data of every kind.
    const t = (await pool.query("INSERT INTO tasks(user_id,pc_id,goal_text,status) VALUES($1,$2,'send me my resume','done') RETURNING id", [u.id, pcId])).rows[0].id;
    await pool.query("INSERT INTO task_steps(task_id,idx,action,args_json,risk,status) VALUES($1,0,'files.search','{\"name\":\"resume\"}','safe','done')", [t]);
    await pool.query("INSERT INTO audit_log(actor,pc_id,event,detail_json) VALUES($1,$2,'plan.created','{\"goal\":\"send me my resume\"}')", [u.id, pcId]);
    await pool.query("INSERT INTO audit_log(actor,event,detail_json) VALUES('anonymous','login.failed','{\"email\":\"gone@x.io\"}')");
    await app.inject({ method: "POST", url: "/push/devices", headers: h(u.token), payload: { token: "fcm-token-account-AAAAAAAA" } });
    const otherAuditBefore = Number((await pool.query("SELECT count(*) n FROM audit_log WHERE actor=$1", [other.id])).rows[0].n);
    expect((await owned(u.id, pcId)).tasks).toBe(1);

    const r = await app.inject({ method: "DELETE", url: "/me", headers: h(u.token), payload: { password: u.password } });
    expect(r.statusCode).toBe(204);

    expect(await owned(u.id, pcId)).toEqual({ users: 0, pcs: 0, tasks: 0, steps: 0, ai: 0, sessions: 0, push: 0, auditByUser: 0 });
    // Audit rows stay (time + event) but carry no details: no goal text, no email, no ids.
    const left = await pool.query("SELECT actor, detail_json FROM audit_log WHERE actor='deleted'");
    expect(left.rowCount).toBeGreaterThanOrEqual(3);
    expect(left.rows.every((x) => JSON.stringify(x.detail_json) === "{}")).toBe(true);
    expect((await pool.query("SELECT 1 FROM audit_log WHERE detail_json::text LIKE '%gone@x.io%' OR detail_json::text LIKE '%send me my resume%'")).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM audit_log WHERE event='user.deleted' AND actor='system'")).rowCount).toBe(1);
    // The PC is disconnected at once and cannot come back.
    expect(await closed).toBe(4403);
    await new Promise((r) => setTimeout(r, 200));   // the socket's close handler runs after the response
    expect((await owned(u.id, pcId)).auditByUser).toBe(0);   // no "offline" row for a PC that no longer exists
    // The session is over and the email is free again.
    expect((await app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken: u.refreshToken } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/auth/login", payload: { email: u.email, password: u.password } })).statusCode).toBe(401);
    // Nobody else is touched.
    expect((await pool.query("SELECT 1 FROM users WHERE id=$1", [other.id])).rowCount).toBe(1);
    expect(Number((await pool.query("SELECT count(*) n FROM audit_log WHERE actor=$1", [other.id])).rows[0].n)).toBe(otherAuditBefore);
    expect(otherPc.ws.readyState).toBe(WebSocket.OPEN);
    otherPc.ws.close();
  });

  it("the audit log is still append-only for everything else", async () => {
    await expect(pool.query("UPDATE audit_log SET detail_json='{}'::jsonb")).rejects.toThrow(/append-only/);
    await expect(pool.query("DELETE FROM audit_log")).rejects.toThrow(/append-only/);
    // Blanking with the erase setting is limited to the ids in it: another user's rows stay refused.
    const someone = await user("someone@x.io");
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('orvia.erase_ids', $1, true)", ["00000000-0000-0000-0000-000000000000"]);
      await expect(c.query("UPDATE audit_log SET actor='deleted', detail_json='{}'::jsonb, pc_id=NULL WHERE actor=$1", [someone.id])).rejects.toThrow(/append-only/);
      await c.query("ROLLBACK");
    } finally { c.release(); }
    await until(async () => true);
  });
});
