import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import type pg from "pg";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { newDevice, signWs, makeSchema, now } from "./helpers.js";

let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>;
let base: string, pcId: string, token: string;
const dev = newDevice();

beforeAll(async () => {
  ({ pool, drop } = await makeSchema("conn"));
  app = buildApp({ pool, jwtSecret: "j".repeat(40), rateLimitMax: 1000 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const creds = { email: "c@x.io", password: "a-long-password-1" };
  const r = await app.inject({ method: "POST", url: "/auth/register", payload: creds });
  token = (await app.inject({ method: "POST", url: "/auth/login", payload: creds })).json().token;
  pcId = (await pool.query(`INSERT INTO pcs(user_id,name,device_pubkey) VALUES($1,'vm',$2) RETURNING id`, [r.json().id, dev.publicKeyB64])).rows[0].id;
});
afterAll(async () => { await app.close(); await drop(); });

function connect(o: { id?: string; key?: ReturnType<typeof newDevice>["privateKey"]; ts?: number; tamper?: boolean } = {}) {
  const id = o.id ?? pcId;
  const s = signWs(o.key ?? dev.privateKey, id, o.ts ?? now());
  const sg = o.tamper ? s.sig.slice(0, -4) + "AAAA" : s.sig;
  return new WebSocket(`ws://${base}/ws/connector?pcId=${id}`, { headers: { "x-palmdeck-ts": String(s.ts), "x-palmdeck-sig": sg } });
}
const opened = (ws: WebSocket) => new Promise<void>((res, rej) => { ws.on("open", res); ws.on("error", rej); });
const closed = (ws: WebSocket) => new Promise<number>((res) => ws.on("close", (c) => res(c)));
const msg = (ws: WebSocket) => new Promise<string>((res) => ws.once("message", (d) => res(d.toString())));
const pcs = async () => (await app.inject({ method: "GET", url: "/pcs", headers: { authorization: `Bearer ${token}` } })).json().items[0];
const until = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 60; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error("timeout"); };

describe("connector websocket (device-key auth)", () => {
  it("rejects: wrong key, tampered signature, stale timestamp, bad id, unknown pc", async () => {
    expect(await closed(connect({ key: newDevice().privateKey }))).toBe(4401);
    expect(await closed(connect({ tamper: true }))).toBe(4401);
    expect(await closed(connect({ ts: now() - 3600 }))).toBe(4401);
    expect(await closed(connect({ id: "not-a-uuid" }))).toBe(4401);
    expect(await closed(connect({ id: "00000000-0000-0000-0000-000000000000" }))).toBe(4401);
  });

  it("a signature for one PC cannot be used for another PC", async () => {
    const other = newDevice();
    const r = await pool.query(`INSERT INTO pcs(user_id,name,device_pubkey) SELECT user_id,'other',$1 FROM pcs LIMIT 1 RETURNING id`, [other.publicKeyB64]);
    const s = signWs(dev.privateKey, pcId); // valid for pcId only
    const ws = new WebSocket(`ws://${base}/ws/connector?pcId=${r.rows[0].id}`, { headers: { "x-palmdeck-ts": String(s.ts), "x-palmdeck-sig": s.sig } });
    expect(await closed(ws)).toBe(4401);
  });

  it("shows the PC online, acks heartbeats, then offline on close", async () => {
    expect((await pcs()).online).toBe(false);
    const ws = connect();
    await opened(ws);
    await until(async () => (await pcs()).online === true);
    const ack = msg(ws);
    ws.send(JSON.stringify({ type: "heartbeat" }));
    expect(JSON.parse(await ack)).toEqual({ type: "ack" });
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

  it("a second connection replaces the first", async () => {
    const a = connect(); await opened(a);
    await until(async () => (await pcs()).online === true);
    const aClosed = closed(a);
    const b = connect(); await opened(b);
    expect(await aClosed).toBe(4000);
    b.close();
  });
});

describe("revocation", () => {
  it("revoking drops the live connection immediately and blocks reconnects", async () => {
    const ws = connect();
    await opened(ws);
    await until(async () => (await pcs()).online === true);
    const c = closed(ws);
    const t0 = Date.now();
    const res = await app.inject({ method: "POST", url: `/pcs/${pcId}/revoke`, headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(200);
    expect(await c).toBe(4403);
    expect(Date.now() - t0).toBeLessThan(1000); // the "revoke under 1 s" number for interviews
    expect(await closed(connect())).toBe(4403);
  });

  it("another user cannot revoke my PC", async () => {
    const creds = { email: "evil@x.io", password: "a-long-password-1" };
    await app.inject({ method: "POST", url: "/auth/register", payload: creds });
    const t = (await app.inject({ method: "POST", url: "/auth/login", payload: creds })).json().token;
    const res = await app.inject({ method: "POST", url: `/pcs/${pcId}/revoke`, headers: { authorization: `Bearer ${t}` } });
    expect(res.statusCode).toBe(404);
  });
});

describe("watch events from the PC", () => {
  let wpc: string;   // own PC + key: earlier tests revoke the shared one
  const wdev = newDevice();
  beforeAll(async () => {
    wpc = (await pool.query(`INSERT INTO pcs(user_id,name,device_pubkey) SELECT user_id,'watcher',$1 FROM pcs LIMIT 1 RETURNING id`, [wdev.publicKeyB64])).rows[0].id;
  });
  const send = async (m: unknown) => { const ws = connect({ id: wpc, key: wdev.privateKey }); await opened(ws); ws.send(JSON.stringify(m)); return ws; };
  const events = async () => (await pool.query(`SELECT event, detail_json FROM audit_log WHERE event LIKE 'watch.%' ORDER BY id`)).rows;

  it("records download.finished and watch.timeout in the audit log", async () => {
    const ws = await send({ type: "event", kind: "download.finished", data: { name: "report.pdf", size: 120, ref: "f_abcdefghij123456" } });
    ws.send(JSON.stringify({ type: "event", kind: "watch.timeout", data: { waitedMinutes: 30 } }));
    await until(async () => (await events()).length >= 2);
    const rows = await events();
    expect(rows.map((r) => r.event)).toEqual(["watch.download_finished", "watch.timed_out"]);
    expect(rows[0].detail_json).toMatchObject({ name: "report.pdf", ref: "f_abcdefghij123456" });
    ws.close();
  });

  it.each([
    ["unknown kind", { type: "event", kind: "disk.formatted", data: {} }],
    ["a path instead of a ref", { type: "event", kind: "download.finished", data: { name: "a", size: 1, ref: "C:\\Users\\x\\a.pdf" } }],
    ["extra field", { type: "event", kind: "download.finished", data: { name: "a", size: 1, ref: "f_abcdefghij123456", path: "/etc" } }],
    ["negative size", { type: "event", kind: "download.finished", data: { name: "a", size: -1, ref: "f_abcdefghij123456" } }],
    ["huge wait", { type: "event", kind: "watch.timeout", data: { waitedMinutes: 99999 } }],
  ])("closes the socket on %s", async (_n, m) => {
    const before = (await events()).length;
    const ws = await send(m);
    expect(await closed(ws)).toBe(4400);
    expect((await events()).length).toBe(before);
  });
});

