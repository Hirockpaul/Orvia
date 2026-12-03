import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import pg from "pg";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { migrate } from "../src/migrate.js";

const url = process.env.DATABASE_URL!;
const schema = `test_${Date.now()}_conn`;
const KEY = "k".repeat(30);
let pool: pg.Pool;
let app: ReturnType<typeof buildApp>;
let base: string;
let pcId: string;
let token: string;

beforeAll(async () => {
  const admin = new pg.Pool({ connectionString: url });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema},public` });
  await migrate(pool);
  app = buildApp({ pool, jwtSecret: "j".repeat(40), connectorDevKey: KEY, rateLimitMax: 1000 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const creds = { email: "c@x.io", password: "a-long-password-1" };
  const r = await app.inject({ method: "POST", url: "/auth/register", payload: creds });
  token = (await app.inject({ method: "POST", url: "/auth/login", payload: creds })).json().token;
  pcId = (await pool.query(`INSERT INTO pcs(user_id,name) VALUES($1,'vm') RETURNING id`, [r.json().id])).rows[0].id;
});
afterAll(async () => {
  await app.close();
  await pool.end();
  const admin = new pg.Pool({ connectionString: url });
  await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin.end();
});

const connect = (opts: { key?: string; id?: string } = {}) =>
  new WebSocket(`ws://${base}/ws/connector?pcId=${opts.id ?? pcId}`, { headers: { authorization: `Bearer ${opts.key ?? KEY}` } });
const opened = (ws: WebSocket) => new Promise<void>((res, rej) => { ws.on("open", res); ws.on("error", rej); });
const closed = (ws: WebSocket) => new Promise<number>((res) => ws.on("close", (c) => res(c)));
const msg = (ws: WebSocket) => new Promise<string>((res) => ws.once("message", (d) => res(d.toString())));
const pcs = async () => (await app.inject({ method: "GET", url: "/pcs", headers: { authorization: `Bearer ${token}` } })).json().items[0];
const until = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 40; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error("timeout"); };

describe("connector websocket", () => {
  it("rejects a wrong key and a bad pcId", async () => {
    expect(await closed(connect({ key: "x".repeat(30) }))).toBe(4401);
    expect(await closed(connect({ id: "not-a-uuid" }))).toBe(4401);
    expect(await closed(connect({ id: "00000000-0000-0000-0000-000000000000" }))).toBe(4403);
  });

  it("shows the PC online, acks heartbeats, then offline on close", async () => {
    expect((await pcs()).online).toBe(false);
    const ws = connect();
    await opened(ws);
    await until(async () => (await pcs()).online === true);
    const ack = msg(ws);
    ws.send(JSON.stringify({ type: "heartbeat" }));
    expect(JSON.parse(await ack)).toEqual({ type: "ack" });
    expect((await pcs()).last_seen).not.toBeNull();
    ws.close();
    await until(async () => (await pcs()).online === false);
  });

  it("closes on an unknown message type", async () => {
    const ws = connect();
    await opened(ws);
    const c = closed(ws);
    ws.send(JSON.stringify({ type: "run", cmd: "calc" }));
    expect(await c).toBe(4400);
  });

  it("a revoked PC cannot connect", async () => {
    await pool.query("UPDATE pcs SET revoked_at=now() WHERE id=$1", [pcId]);
    expect(await closed(connect())).toBe(4403);
    await pool.query("UPDATE pcs SET revoked_at=NULL WHERE id=$1", [pcId]);
  });

  it("a second connection replaces the first", async () => {
    const a = connect(); await opened(a);
    const aClosed = closed(a);
    const b = connect(); await opened(b);
    expect(await aClosed).toBe(4000);
    b.close();
  });
});
