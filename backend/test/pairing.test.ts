import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import type pg from "pg";
import { buildApp } from "../src/app.js";
import { newDevice, signPair, makeSchema, now, sig } from "./helpers.js";
import { pairMessage, hashCode, generateCode, normalizeCode } from "../src/deviceauth.js";

let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>;
const SECRET = "s".repeat(40);

beforeAll(async () => {
  ({ pool, drop } = await makeSchema("pair"));
  app = buildApp({ pool, jwtSecret: SECRET, rateLimitMax: 1000 });
  await app.ready();
});
afterAll(async () => { await app.close(); await drop(); });

const post = (url: string, payload: unknown, token?: string) =>
  app.inject({ method: "POST", url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : {} });

let n = 0;
async function user() {
  const creds = { email: `u${++n}@x.io`, password: "a-long-password-1" };
  const r = await post("/auth/register", creds);
  const l = await post("/auth/login", creds);
  return { id: r.json().id as string, token: l.json().token as string };
}
async function start(name = "My PC") {
  const dev = newDevice();
  const res = await post("/pairing/start", { publicKey: dev.publicKeyB64, name });
  return { dev, res, ...res.json() } as { dev: ReturnType<typeof newDevice>; res: any; pairingId: string; code: string };
}
const poll = (s: { dev: ReturnType<typeof newDevice>; pairingId: string }) =>
  post(`/pairing/${s.pairingId}/poll`, signPair(s.dev.privateKey, s.pairingId, "poll"));
const allow = (s: { dev: ReturnType<typeof newDevice>; pairingId: string }, level = "standard") =>
  post(`/pairing/${s.pairingId}/allow`, { ...signPair(s.dev.privateKey, s.pairingId, "allow", now(), level), accessLevel: level });

describe("pairing happy path", () => {
  it("start → claim → poll → allow creates the PC for the claiming user", async () => {
    const u = await user();
    const s = await start("Lab PC");
    expect(s.res.statusCode).toBe(201);
    expect(s.code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);

    expect((await poll(s)).json().state).toBe("waiting");
    const claim = await post("/pairing/claim", { code: s.code }, u.token);
    expect(claim.statusCode).toBe(200);
    expect(claim.json().pcName).toBe("Lab PC");

    const polled = (await poll(s)).json();
    expect(polled.state).toBe("claimed");
    expect(polled.userHint).toMatch(/\*\*\*@x\.io$/); // never the full email

    const done = await allow(s, "standard");
    expect(done.statusCode).toBe(200);
    const pcs = (await app.inject({ method: "GET", url: "/pcs", headers: { authorization: `Bearer ${u.token}` } })).json().items;
    expect(pcs).toHaveLength(1);
    expect(pcs[0]).toMatchObject({ name: "Lab PC", access_level: "standard" });
    expect((await poll(s)).json().state).toBe("allowed");
  });

  it("accepts the code with lowercase, spaces and dashes", async () => {
    const u = await user();
    const s = await start();
    const messy = `${s.code.slice(0, 4)}-${s.code.slice(4)}`.toLowerCase();
    expect((await post("/pairing/claim", { code: ` ${messy} ` }, u.token)).statusCode).toBe(200);
  });
});

describe("pairing attacks", () => {
  it("a code is single use: second claim (even by the same user) fails", async () => {
    const a = await user(), b = await user();
    const s = await start();
    expect((await post("/pairing/claim", { code: s.code }, a.token)).statusCode).toBe(200);
    expect((await post("/pairing/claim", { code: s.code }, b.token)).statusCode).toBe(404);
    expect((await post("/pairing/claim", { code: s.code }, a.token)).statusCode).toBe(404);
  });

  it("concurrent claims: exactly one wins", async () => {
    const users = await Promise.all([user(), user(), user(), user()]);
    const s = await start();
    const results = await Promise.all(users.map((u) => post("/pairing/claim", { code: s.code }, u.token)));
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
  });

  it("expired codes are rejected", async () => {
    const u = await user();
    const s = await start();
    await pool.query("UPDATE pairing_codes SET expires_at = now() - interval '1 second' WHERE id=$1", [s.pairingId]);
    expect((await post("/pairing/claim", { code: s.code }, u.token)).statusCode).toBe(404);
    expect((await poll(s)).json().state).toBe("expired");
  });

  it("wrong code, garbage, and unauthenticated claims are rejected the same way", async () => {
    const u = await user();
    expect((await post("/pairing/claim", { code: "AAAAAAAA" }, u.token)).statusCode).toBe(404);
    expect((await post("/pairing/claim", { code: "" }, u.token)).statusCode).toBe(404);
    expect((await post("/pairing/claim", { code: "AAAAAAAA" })).statusCode).toBe(401);
  });

  it("the phone alone CANNOT complete pairing: allow needs the PC's private key", async () => {
    const u = await user();
    const s = await start();
    await post("/pairing/claim", { code: s.code }, u.token);
    const attacker = newDevice();
    const forged = await post(`/pairing/${s.pairingId}/allow`,
      { ...signPair(attacker.privateKey, s.pairingId, "allow", now(), "full"), accessLevel: "full" }, u.token);
    expect(forged.statusCode).toBe(401);
    expect((await post(`/pairing/${s.pairingId}/allow`, { accessLevel: "full" }, u.token)).statusCode).toBe(401);
    const { rows } = await pool.query("SELECT count(*)::int n FROM pcs WHERE user_id=$1", [u.id]);
    expect(rows[0].n).toBe(0);
  });

  it("allow before any phone claimed it is refused", async () => {
    const s = await start();
    expect((await allow(s)).statusCode).toBe(409);
  });

  it("allow cannot be replayed or repeated", async () => {
    const u = await user();
    const s = await start();
    await post("/pairing/claim", { code: s.code }, u.token);
    const body = { ...signPair(s.dev.privateKey, s.pairingId, "allow", now(), "basic"), accessLevel: "basic" };
    expect((await post(`/pairing/${s.pairingId}/allow`, body)).statusCode).toBe(200);
    expect((await post(`/pairing/${s.pairingId}/allow`, body)).statusCode).toBe(409); // exact replay
    expect((await allow(s)).statusCode).toBe(409); // fresh signature, still used
    const { rows } = await pool.query("SELECT count(*)::int n FROM pcs WHERE user_id=$1", [u.id]);
    expect(rows[0].n).toBe(1);
  });

  it("signature is bound to the access level (cannot be upgraded in transit)", async () => {
    const u = await user();
    const s = await start();
    await post("/pairing/claim", { code: s.code }, u.token);
    const signedForBasic = signPair(s.dev.privateKey, s.pairingId, "allow", now(), "basic");
    const res = await post(`/pairing/${s.pairingId}/allow`, { ...signedForBasic, accessLevel: "full" });
    expect(res.statusCode).toBe(401);
  });

  it("signatures are bound to the action (a poll signature cannot allow)", async () => {
    const u = await user();
    const s = await start();
    await post("/pairing/claim", { code: s.code }, u.token);
    const pollSig = signPair(s.dev.privateKey, s.pairingId, "poll");
    expect((await post(`/pairing/${s.pairingId}/allow`, { ...pollSig, accessLevel: "basic" })).statusCode).toBe(401);
  });

  it("stale timestamps are rejected", async () => {
    const s = await start();
    const old = now() - 3600;
    const res = await post(`/pairing/${s.pairingId}/poll`, { ts: old, sig: sig(s.dev.privateKey, pairMessage(s.pairingId, "poll", old)) });
    expect(res.statusCode).toBe(401);
  });

  it("owner can deny on the PC; a denied pairing cannot be claimed or allowed", async () => {
    const u = await user();
    const s = await start();
    const d = await post(`/pairing/${s.pairingId}/deny`, signPair(s.dev.privateKey, s.pairingId, "deny"));
    expect(d.json().state).toBe("denied");
    expect((await post("/pairing/claim", { code: s.code }, u.token)).statusCode).toBe(404);
    expect((await allow(s)).statusCode).toBe(409);
  });

  it("rejects bad public keys (wrong type/curve, garbage)", async () => {
    for (const publicKey of ["x".repeat(100), Buffer.alloc(91).toString("base64")])
      expect((await post("/pairing/start", { publicKey, name: "x" })).statusCode).toBe(400);
  });

  it("code is stored only as a hash and never appears in the audit log", async () => {
    const s = await start();
    const { rows } = await pool.query("SELECT code_hash FROM pairing_codes WHERE id=$1", [s.pairingId]);
    expect(rows[0].code_hash).not.toContain(s.code);
    expect(rows[0].code_hash).toBe(hashCode(s.code, SECRET));
    const audit = await pool.query("SELECT detail_json FROM audit_log");
    expect(JSON.stringify(audit.rows)).not.toContain(s.code);
  });
});

describe("pairing rate limits", () => {
  it("claim attempts are throttled (code brute force)", async () => {
    const limited = buildApp({ pool, jwtSecret: SECRET, rateLimitMax: 3 });
    await limited.ready();
    const creds = { email: "rl@x.io", password: "a-long-password-1" };
    await limited.inject({ method: "POST", url: "/auth/register", payload: creds });
    const t = (await limited.inject({ method: "POST", url: "/auth/login", payload: creds })).json().token;
    const codes: number[] = [];
    for (let i = 0; i < 8; i++)
      codes.push((await limited.inject({ method: "POST", url: "/pairing/claim", payload: { code: "ZZZZZZZZ" }, headers: { authorization: `Bearer ${t}` } })).statusCode);
    await limited.close();
    expect(codes).toContain(429);
  });
});

describe("code helpers", () => {
  it("generates unambiguous, varied codes", () => {
    const set = new Set(Array.from({ length: 500 }, () => generateCode()));
    expect(set.size).toBe(500);
    for (const c of set) expect(c).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
    expect(normalizeCode(" ab-cd 12 ")).toBe("ABCD12");
  });
});
