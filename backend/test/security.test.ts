import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import { createHmac, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { generateSigningKey } from "../src/approvals.js";
import { newDevice, signPair, signWs, makeSchema, now } from "./helpers.js";

// Attacks, not features: every test here tries to do something an attacker would, and expects it to fail.
let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>, base: string;
const SECRET = "s".repeat(40);
const key = generateSigningKey();
const dev = newDevice();
let alice: { id: string; token: string; refresh: string }, bob: { id: string; token: string };
let pcId: string, taskId: string, approvalId: string, transferId: string;
const H = (t: string) => ({ authorization: `Bearer ${t}` });

async function signUp(email: string) {
  const creds = { email, password: "a-long-password-1" };
  const reg = await app.inject({ method: "POST", url: "/auth/register", payload: creds });
  const login = (await app.inject({ method: "POST", url: "/auth/login", payload: creds })).json();
  return { id: reg.json().id as string, token: login.token as string, refresh: login.refreshToken as string };
}

beforeAll(async () => {
  ({ pool, drop } = await makeSchema("sec"));
  app = buildApp({ pool, jwtSecret: SECRET, rateLimitMax: 1000, approvalSigningKey: key.privateKeyB64 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `127.0.0.1:${(app.server.address() as { port: number }).port}`;
  alice = await signUp("alice@x.io"); bob = await signUp("bob@x.io");
  pcId = (await pool.query(`INSERT INTO pcs(user_id,name,access_level,device_pubkey) VALUES($1,'alice-pc','standard',$2) RETURNING id`, [alice.id, dev.publicKeyB64])).rows[0].id;
  taskId = (await app.inject({ method: "POST", url: `/pcs/${pcId}/plan`, headers: H(alice.token), payload: { goal: "lock my pc" } })).json().taskId;
  approvalId = (await pool.query(
    `INSERT INTO command_approvals(user_id,pc_id,action,args_json,card_text,expires_at) VALUES($1,$2,'system.lock','{}','Lock the PC', now()+interval '5 min') RETURNING id`, [alice.id, pcId])).rows[0].id;
  transferId = (await pool.query(
    `INSERT INTO transfers(id,pc_id,user_id,step_id,name,size,sha256,content,expires_at) VALUES($1,$2,$3,$4,'secret.pdf',3,$5,$6, now()+interval '1 hour') RETURNING id`,
    [randomUUID(), pcId, alice.id, randomUUID(), "0".repeat(64), Buffer.from("abc")])).rows[0].id;
});
afterAll(async () => { await app.close(); await drop(); });

// ------------------------------------------------------------------------------------------------ another user's data
describe("another user cannot reach my things (and cannot even tell they exist)", () => {
  const ghost = randomUUID();
  const cases: [string, string, (id: string) => string, () => string, object?][] = [
    ["GET", "task", (i) => `/tasks/${i}`, () => taskId],
    ["POST", "task run", (i) => `/tasks/${i}/run`, () => taskId],
    ["POST", "task stop", (i) => `/tasks/${i}/stop`, () => taskId],
    ["POST", "approval decision", (i) => `/approvals/${i}/decision`, () => approvalId, { decision: "approve" }],
    ["POST", "PC revoke", (i) => `/pcs/${i}/revoke`, () => pcId],
    ["POST", "PC command", (i) => `/pcs/${i}/commands`, () => pcId, { action: "system.lock", args: {} }],
    ["POST", "PC plan", (i) => `/pcs/${i}/plan`, () => pcId, { goal: "lock my pc" }],
    ["GET", "file transfer", (i) => `/transfers/${i}`, () => transferId],
  ];
  for (const [method, name, url, id, payload] of cases) {
    it(`${name}: bob gets exactly what he would get for an id that does not exist`, async () => {
      const real = await app.inject({ method: method as "GET", url: url(id()), headers: H(bob.token), payload });
      const none = await app.inject({ method: method as "GET", url: url(ghost), headers: H(bob.token), payload });
      expect(real.statusCode).toBe(none.statusCode);
      expect([404, 409]).toContain(real.statusCode);          // 409 = "that is not running": the same answer for a stranger's task and for no task at all
      expect(real.body).toBe(none.body);
    });
  }

  it("lists never include someone else's ids", async () => {
    for (const url of ["/pcs", "/tasks", "/approvals", "/audit"]) {
      const body = (await app.inject({ method: "GET", url, headers: H(bob.token) })).body;
      for (const secret of [pcId, taskId, approvalId, transferId, alice.id]) expect(body).not.toContain(secret);
    }
  });

  it("after all of that, alice's things are untouched", async () => {
    expect((await app.inject({ method: "GET", url: `/tasks/${taskId}`, headers: H(alice.token) })).json().status).toBe("planned");
    expect((await pool.query("SELECT state FROM command_approvals WHERE id=$1", [approvalId])).rows[0].state).toBe("pending");
    expect((await pool.query("SELECT revoked_at FROM pcs WHERE id=$1", [pcId])).rows[0].revoked_at).toBeNull();
    expect((await app.inject({ method: "GET", url: `/transfers/${transferId}`, headers: H(alice.token) })).statusCode).toBe(200);
  });

  it("no token, junk token: every protected route says 401", async () => {
    for (const [method, , url, id, payload] of cases)
      for (const headers of [{}, { authorization: "Bearer nope" }, { authorization: "Basic YWxpY2U6cGFzcw==" }])
        expect((await app.inject({ method: method as "GET", url: url(id()), headers, payload })).statusCode).toBe(401);
  });
});

// ------------------------------------------------------------------------------------------------ forged / abused tokens
describe("forged and misused tokens", () => {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const forge = (alg: string, payload: object, secret: string) => {
    const head = `${b64({ alg, typ: "JWT" })}.${b64(payload)}`;
    return `${head}.${alg === "none" ? "" : createHmac("sha256", secret).update(head).digest("base64url")}`;
  };
  const status = async (token: string) => (await app.inject({ method: "GET", url: "/pcs", headers: H(token) })).statusCode;
  const exp = () => Math.floor(Date.now() / 1000) + 600;

  it("rejects alg=none, a wrong secret, and an expired token", async () => {
    expect(await status(forge("none", { sub: alice.id, exp: exp() }, ""))).toBe(401);
    expect(await status(forge("HS256", { sub: alice.id, exp: exp() }, "x".repeat(40)))).toBe(401);
    expect(await status(forge("HS256", { sub: alice.id, exp: Math.floor(Date.now() / 1000) - 10 }, SECRET))).toBe(401);
    expect(await status(forge("HS256", { sub: alice.id, exp: exp() }, SECRET))).toBe(200);       // control: a correctly signed one works
  });

  it("changing the user inside a real token breaks it", async () => {
    const [h, , s] = alice.token.split(".");
    expect(await status(`${h}.${b64({ sub: bob.id, exp: exp() })}.${s}`)).toBe(401);
  });

  it("a refresh token is not an access token", async () => {
    expect(await status(alice.refresh)).toBe(401);
  });

  it("a signed token for a user that does not exist reaches nothing", async () => {
    const t = forge("HS256", { sub: randomUUID(), exp: exp() }, SECRET);
    expect((await app.inject({ method: "GET", url: "/tasks", headers: H(t) })).json().items).toEqual([]);
    expect((await app.inject({ method: "GET", url: "/pcs", headers: H(t) })).json().items).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------ pairing replay
describe("pairing replay", () => {
  it("a signature made for one pairing cannot drive another pairing", async () => {
    const k = newDevice();
    // The signature binds the pairing id, so a "poll" signature for id A is garbage for id B.
    const a = randomUUID(), b = randomUUID();
    const sigForA = signPair(k.privateKey, a, "poll");
    for (const id of [a, b]) {
      const r = await app.inject({ method: "POST", url: `/pairing/${id}/poll`, payload: sigForA });
      expect([401, 404]).toContain(r.statusCode);       // never 200: neither is a real pairing for this key
    }
  });

  it("an allowed pairing's code cannot be claimed again by someone else", async () => {
    const k = newDevice();
    const s = (await app.inject({ method: "POST", url: "/pairing/start", payload: { name: "replay-pc", publicKey: k.publicKeyB64 } })).json();
    expect(s.code).toBeTruthy();
    const claim = (t: string) => app.inject({ method: "POST", url: "/pairing/claim", headers: H(t), payload: { code: s.code } });
    expect((await claim(alice.token)).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `/pairing/${s.pairingId}/allow`, payload: { accessLevel: "basic", ...signPair(k.privateKey, s.pairingId, "allow", now(), "basic") } })).statusCode).toBe(200);
    for (const who of [alice, bob]) expect((await claim(who.token)).statusCode).toBeGreaterThanOrEqual(400);   // the code is dead for everyone, including the first claimer
  });
});

// ------------------------------------------------------------------------------------------------ rate limits
const SRC = join(__dirname, "..", "src");
function discoverRoutes(): string[] {
  const files = [join(SRC, "app.ts"), ...readdirSync(join(SRC, "routes")).map((f) => join(SRC, "routes", f))];
  const found = new Set<string>();
  for (const f of files)
    for (const m of readFileSync(f, "utf8").matchAll(/\b(?:app|upload)\.(get|post|put|delete|patch)\b[\s\S]{0,160}?\(\s*"(\/[^"]*)"/g)) found.add(`${m[1]!.toUpperCase()} ${m[2]}`);
  return [...found].sort();
}
const NO_LIMIT_NEEDED = new Set(["GET /health"]);        // answers a constant, touches no database
const WS_ROUTE = "GET /ws/connector";                      // limited at the upgrade; tested with real sockets below

describe("rate limits", () => {
  it("the route list this test sees is complete (so a new route cannot slip past it)", () => {
    const routes = discoverRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(30);
    for (const must of ["POST /auth/login", "GET /transfers/:id", "POST /transfers", WS_ROUTE, "GET /tasks", "POST /pcs/:id/revoke"]) expect(routes).toContain(must);
  });

  it("every route except /health stops a flood with 429", async () => {
    const limited = buildApp({ pool, jwtSecret: SECRET, rateLimitMax: 2, approvalSigningKey: key.privateKeyB64 });
    await limited.ready();
    const unlimited: string[] = [];
    let n = 1;
    for (const r of discoverRoutes()) {
      if (NO_LIMIT_NEEDED.has(r) || r === WS_ROUTE) continue;
      const [method, path] = r.split(" ") as [string, string];
      const ip = `10.9.${Math.floor(n / 250)}.${n++ % 250 + 1}`;       // each route gets its own client address
      let hit = false;
      for (let i = 0; i < 150 && !hit; i++) {
        const res = await limited.inject({ method: method as "GET", url: path.replace(/:id/g, randomUUID()), remoteAddress: ip, headers: H(alice.token), payload: method === "GET" ? undefined : {} });
        hit = res.statusCode === 429;
      }
      if (!hit) unlimited.push(r);
    }
    await limited.close();
    expect(unlimited).toEqual([]);
  }, 120_000);

  it("one noisy user cannot lock out another user who shares the same address (mobile carriers do this)", async () => {
    const limited = buildApp({ pool, jwtSecret: SECRET, rateLimitMax: 2 });
    await limited.ready();
    const get = (t: string) => limited.inject({ method: "GET", url: "/tasks", remoteAddress: "10.7.7.7", headers: H(t) });
    let throttled = false;
    for (let i = 0; i < 80 && !throttled; i++) throttled = (await get(alice.token)).statusCode === 429;
    expect(throttled).toBe(true);
    expect((await get(alice.token)).statusCode).toBe(429);
    expect((await get(bob.token)).statusCode).toBe(200);
    await limited.close();
  });

  it("a spoofed X-Forwarded-For does not buy a fresh allowance (when no proxy is trusted)", async () => {
    const limited = buildApp({ pool, jwtSecret: SECRET, rateLimitMax: 3 });
    await limited.ready();
    const codes: number[] = [];
    for (let i = 0; i < 8; i++)
      codes.push((await limited.inject({ method: "POST", url: "/auth/login", remoteAddress: "10.1.1.1", headers: { "x-forwarded-for": `203.0.113.${i}` }, payload: { email: "a@b.cd", password: "wrongwrong12" } })).statusCode);
    await limited.close();
    expect(codes).toContain(429);
  });

  it("behind a trusted proxy, people are told apart by the forwarded address", async () => {
    const limited = buildApp({ pool, jwtSecret: SECRET, rateLimitMax: 3, trustProxy: 1 });
    await limited.ready();
    const login = (xff: string) => limited.inject({ method: "POST", url: "/auth/login", remoteAddress: "10.1.1.1", headers: { "x-forwarded-for": xff }, payload: { email: "a@b.cd", password: "wrongwrong12" } });
    for (let i = 0; i < 8; i++) await login("198.51.100.7");                       // one noisy client is throttled...
    expect((await login("198.51.100.7")).statusCode).toBe(429);
    expect((await login("198.51.100.8")).statusCode).toBe(401);                    // ...without locking everyone else out
    await limited.close();
  });
});

// ------------------------------------------------------------------------------------------------ connector websocket abuse
describe("connector websocket abuse", () => {
  const url = (id = pcId) => `ws://${base}/ws/connector?pcId=${id}`;
  const hdr = (s: { ts: number; sig: string }) => ({ "x-palmdeck-ts": String(s.ts), "x-palmdeck-sig": s.sig });
  const closeCode = (ws: WebSocket, ms = 3000) => new Promise<number>((res) => { const t = setTimeout(() => { res(-2); ws.terminate(); }, ms); ws.on("close", (c) => { clearTimeout(t); res(c); }); ws.on("error", () => { clearTimeout(t); res(-1); }); });   // -2 = it stayed open
  const open = (ws: WebSocket) => new Promise<void>((res, rej) => { ws.on("open", res); ws.on("error", rej); });

  it("a captured handshake cannot be replayed", async () => {
    const s = signWs(dev.privateKey, pcId);
    const first = new WebSocket(url(), { headers: hdr(s) });
    await open(first);
    first.close(); await closeCode(first);
    expect(await closeCode(new WebSocket(url(), { headers: hdr(s) }))).toBe(4401);        // same ts + same signature: refused
    const fresh = new WebSocket(url(), { headers: hdr(signWs(dev.privateKey, pcId)) });      // a genuine reconnect (new signature) still works
    await open(fresh); fresh.close(); await closeCode(fresh);
  });

  it("a captured handshake cannot be replayed against a SECOND server process either", async () => {
    const second = buildApp({ pool, jwtSecret: SECRET });                                     // same database, separate process state
    await second.listen({ port: 0, host: "127.0.0.1" });
    const b2 = `127.0.0.1:${(second.server.address() as { port: number }).port}`;
    try {
      const before = Number((await pool.query("SELECT count(*) FROM used_handshakes")).rows[0].count);
      const s = signWs(dev.privateKey, pcId);
      const first = new WebSocket(url(), { headers: hdr(s) });
      await open(first);                                                                      // "open" fires BEFORE the server finishes checking the handshake,
      for (let i = 0; i < 100 && Number((await pool.query("SELECT count(*) FROM used_handshakes")).rows[0].count) === before; i++) await new Promise((r) => setTimeout(r, 30));   // so wait until it is recorded
      first.close(); await closeCode(first);
      expect(await closeCode(new WebSocket(`ws://${b2}/ws/connector?pcId=${pcId}`, { headers: hdr(s) }))).toBe(4401);
    } finally { await second.close(); }
  });

  it("a flood of messages gets the PC disconnected instead of hammering the database", async () => {
    const ws = new WebSocket(url(), { headers: hdr(signWs(dev.privateKey, pcId)) });
    await open(ws);
    const gone = closeCode(ws);
    for (let i = 0; i < 400; i++) ws.send(JSON.stringify({ type: "heartbeat" }));
    expect(await gone).toBe(4429);
  });

  it("a flood of unauthenticated connection attempts is throttled", async () => {
    const limited = buildApp({ pool, jwtSecret: SECRET, rateLimitMax: 2 });
    await limited.listen({ port: 0, host: "127.0.0.1" });
    const b = `127.0.0.1:${(limited.server.address() as { port: number }).port}`;
    const outcomes: string[] = [];
    for (let i = 0; i < 40; i++) {
      const ws = new WebSocket(`ws://${b}/ws/connector?pcId=${randomUUID()}`, { headers: hdr(signWs(newDevice().privateKey, randomUUID())) });
      outcomes.push(await new Promise<string>((res) => { ws.on("unexpected-response", (_q, r) => res(String(r.statusCode))); ws.on("close", (c) => res(`close${c}`)); ws.on("error", () => res("error")); }));
    }
    await limited.close();
    expect(outcomes).toContain("429");
  }, 60_000);

  it("garbage, oversized and wrongly-typed messages close the socket", async () => {
    for (const payload of ["not json", JSON.stringify({ type: "result", stepId: "nope", ok: "yes" }), JSON.stringify({ type: "event", kind: "disk.formatted", data: {} }), "x".repeat(70_000)]) {
      // Each message gets its OWN PC: a socket "opens" before the server has registered it, so a late registration left over from an
      // earlier test for the shared PC could replace this one (close code 4000) and make the test fail at random.
      const k = newDevice();                                                  // a PC's device key is unique in the database
      const own = (await pool.query(`INSERT INTO pcs(user_id,name,access_level,device_pubkey) VALUES($1,'abuse-pc','standard',$2) RETURNING id`, [alice.id, k.publicKeyB64])).rows[0].id;
      const ws = new WebSocket(url(own), { headers: hdr(signWs(k.privateKey, own)) });
      await open(ws);
      const gone = closeCode(ws);
      ws.send(payload);
      expect([4400, 1009]).toContain(await gone);
    }
  });
});

// ------------------------------------------------------------------------------------------------ found by the 6.2 measurements
describe("pairing keeps working while a person takes their time", () => {
  it("the PC polling for the whole life of a code (every second, ~2 minutes) is never throttled", async () => {
    const real = buildApp({ pool, jwtSecret: SECRET });                       // the DEFAULT limits, as in production
    await real.ready();
    const k = newDevice();
    const s = (await real.inject({ method: "POST", url: "/pairing/start", remoteAddress: "10.5.5.5", payload: { name: "slow-pc", publicKey: k.publicKeyB64 } })).json();
    const codes: number[] = [];
    for (let i = 0; i < 100; i++)                                              // a minute's worth of polls at one per second, and more
      codes.push((await real.inject({ method: "POST", url: `/pairing/${s.pairingId}/poll`, remoteAddress: "10.5.5.5", payload: signPair(k.privateKey, s.pairingId, "poll") })).statusCode);
    await real.close();
    expect(codes.filter((c) => c === 429)).toEqual([]);
    expect(new Set(codes)).toEqual(new Set([200]));
  });
});
