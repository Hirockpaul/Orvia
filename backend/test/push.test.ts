import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import { createVerify, generateKeyPairSync } from "node:crypto";
import type pg from "pg";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { generateSigningKey } from "../src/approvals.js";
import { FcmSender } from "../src/push/fcm.js";
import type { PushMessage, PushOutcome, PushSender } from "../src/push/sender.js";
import { newDevice, signWs, makeSchema } from "./helpers.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = {
  project_id: "palmdeck-test", client_email: "svc@palmdeck-test.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};
const msg: PushMessage = { title: "t", body: "b", data: { type: "approval" } };

function fcm(handler: (url: string, init: RequestInit) => Response, clock = { t: 1_700_000_000_000 }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return handler(url, init); }) as unknown as typeof fetch;
  return { s: new FcmSender(SA, f, () => clock.t), calls, clock };
}
const tokenOk = () => new Response(JSON.stringify({ access_token: "ya29.access-token", expires_in: 3600 }), { status: 200 });

describe("FCM adapter", () => {
  it("signs a valid RS256 assertion for the right scope", () => {
    const { s } = fcm(() => tokenOk());
    const [h, c, sig] = s.assertion().split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(c, "base64url").toString());
    expect(claims).toMatchObject({ iss: SA.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token" });
    expect(claims.exp - claims.iat).toBe(3600);
    expect(createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("gets a token, sends the message, and caches the token", async () => {
    const { s, calls } = fcm((url) => (url.includes("oauth2") ? tokenOk() : new Response("{}", { status: 200 })));
    expect(await s.send("device-token-1234567890", msg)).toBe("ok");
    expect(await s.send("device-token-1234567890", msg)).toBe("ok");
    expect(calls.filter((c) => c.url.includes("oauth2")).length).toBe(1);
    const send = calls.find((c) => c.url.includes("messages:send"))!;
    expect(send.url).toBe("https://fcm.googleapis.com/v1/projects/palmdeck-test/messages:send");
    expect((send.init.headers as Record<string, string>).authorization).toBe("Bearer ya29.access-token");
    expect(JSON.parse(send.init.body as string).message).toMatchObject({ token: "device-token-1234567890", notification: { title: "t", body: "b" }, data: { type: "approval" } });
    expect(send.init.redirect).toBe("error");
  });

  it("refreshes an expired access token", async () => {
    const { s, calls, clock } = fcm((url) => (url.includes("oauth2") ? tokenOk() : new Response("{}", { status: 200 })));
    await s.send("tok-aaaaaaaaaaaaaaaaaaaa", msg);
    clock.t += 3600_000;
    await s.send("tok-aaaaaaaaaaaaaaaaaaaa", msg);
    expect(calls.filter((c) => c.url.includes("oauth2")).length).toBe(2);
  });

  it("maps outcomes: 404 = invalid token, others = transient error, 401 drops the cached token", async () => {
    let status = 404; const { s, calls } = fcm((url) => (url.includes("oauth2") ? tokenOk() : new Response("secret body", { status })));
    expect(await s.send("tok-aaaaaaaaaaaaaaaaaaaa", msg)).toBe("invalid_token");
    status = 500; expect(await s.send("tok-aaaaaaaaaaaaaaaaaaaa", msg)).toBe("error");
    status = 401; expect(await s.send("tok-aaaaaaaaaaaaaaaaaaaa", msg)).toBe("error");
    status = 200; await s.send("tok-aaaaaaaaaaaaaaaaaaaa", msg);
    expect(calls.filter((c) => c.url.includes("oauth2")).length).toBe(2); // re-authenticated after the 401
  });

  it("never throws: auth failure, bad token response, network error", async () => {
    expect(await fcm(() => new Response("no", { status: 401 })).s.send("tok-aaaaaaaaaaaaaaaaaaaa", msg)).toBe("error");
    expect(await fcm(() => new Response('{"access_token":1}', { status: 200 })).s.send("tok-aaaaaaaaaaaaaaaaaaaa", msg)).toBe("error");
    expect(await fcm(() => { throw new TypeError("fetch failed"); }).s.send("tok-aaaaaaaaaaaaaaaaaaaa", msg)).toBe("error");
  });

  it("rejects a malformed service account file", () => {
    expect(() => new FcmSender({ ...SA, project_id: "x/../y" } as never)).not.toThrow(); // constructor trusts parsed input ...
    expect(() => FcmSender.fromFile("package.json")).toThrow();                              // ... fromFile validates
  });
});

describe("push registration + notifications", () => {
  let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>, base: string;
  let tok1: string, tok2: string, uid1: string, pcStd: string, pcDev = newDevice();
  const sent: { token: string; msg: PushMessage }[] = [];
  let outcome: PushOutcome = "ok";
  const sender: PushSender = { send: async (token, m) => { sent.push({ token, msg: m }); return outcome; } };
  const T1 = "fcm-token-one-AAAAAAAAAAAAAAAA", T2 = "fcm-token-two-BBBBBBBBBBBBBBBB";
  const h = (t: string) => ({ authorization: `Bearer ${t}` });
  const until = async (fn: () => boolean | Promise<boolean>) => { for (let i = 0; i < 60; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error("timeout"); };

  beforeAll(async () => {
    ({ pool, drop } = await makeSchema("push"));
    app = buildApp({ pool, jwtSecret: "u".repeat(40), rateLimitMax: 1000, pushSender: sender, approvalSigningKey: generateSigningKey().privateKeyB64, aiProvider: undefined });
    await app.listen({ port: 0, host: "127.0.0.1" });
    base = `127.0.0.1:${(app.server.address() as { port: number }).port}`;
    const mk = async (email: string) => {
      const c = { email, password: "a-long-password-1" };
      const r = await app.inject({ method: "POST", url: "/auth/register", payload: c });
      return { id: r.json().id as string, token: (await app.inject({ method: "POST", url: "/auth/login", payload: c })).json().token as string };
    };
    const u1 = await mk("a@x.io"), u2 = await mk("b@x.io"); tok1 = u1.token; tok2 = u2.token; uid1 = u1.id;
    pcStd = (await pool.query(`INSERT INTO pcs(user_id,name,access_level,device_pubkey) VALUES($1,'Home PC','standard',$2) RETURNING id`, [uid1, pcDev.publicKeyB64])).rows[0].id;
  });
  afterAll(async () => { await app.close(); await drop(); });
  const reg = (t: string, token: string) => app.inject({ method: "POST", url: "/push/devices", headers: h(t), payload: { token } });

  it("registers a token (idempotent), requires auth, validates input", async () => {
    expect((await reg(tok1, T1)).statusCode).toBe(204);
    expect((await reg(tok1, T1)).statusCode).toBe(204);
    expect((await pool.query("SELECT count(*)::int c FROM push_devices")).rows[0].c).toBe(1);
    expect((await app.inject({ method: "POST", url: "/push/devices", payload: { token: T1 } })).statusCode).toBe(401);
    for (const bad of ["short", "x".repeat(5000), "has spaces and <script> in it!!", 123]) expect((await reg(tok1, bad as string)).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/push/devices", headers: h(tok1), payload: { token: T1, user_id: "x" } })).statusCode).toBe(400);
  });

  it("unregister only removes your own token", async () => {
    await reg(tok1, T2);
    await app.inject({ method: "DELETE", url: "/push/devices", headers: h(tok2), payload: { token: T2 } }); // other user: no effect
    expect((await pool.query("SELECT count(*)::int c FROM push_devices")).rows[0].c).toBe(2);
    await app.inject({ method: "DELETE", url: "/push/devices", headers: h(tok1), payload: { token: T2 } });
    expect((await pool.query("SELECT count(*)::int c FROM push_devices")).rows[0].c).toBe(1);
  });

  it("an approval request pushes the card (from validated args) to the owner's phone only", async () => {
    sent.length = 0;
    await reg(tok2, "fcm-token-other-user-CCCCCCCC");
    const r = await app.inject({ method: "POST", url: `/pcs/${pcStd}/commands`, headers: h(tok1), payload: { action: "system.shutdown", args: { delaySeconds: 30 } } });
    expect(r.statusCode).toBe(202);
    await until(() => sent.length >= 1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.token).toBe(T1);
    expect(sent[0]!.msg).toEqual({ title: "Approval needed", body: "Shut down this PC in 30 seconds", data: { type: "approval", approvalId: r.json().approvalId, pcId: pcStd } });
    expect((await pool.query("SELECT detail_json FROM audit_log WHERE event='push.sent'")).rows.length).toBeGreaterThan(0);
  });

  it("a finished download pushes a generic message: no file name", async () => {
    sent.length = 0;
    const s = signWs(pcDev.privateKey, pcStd);
    const ws = new WebSocket(`ws://${base}/ws/connector?pcId=${pcStd}`, { headers: { "x-palmdeck-ts": String(s.ts), "x-palmdeck-sig": s.sig } });
    await new Promise<void>((res, rej) => { ws.on("open", res); ws.on("error", rej); });
    ws.send(JSON.stringify({ type: "event", kind: "download.finished", data: { name: "tax-return-2025.pdf", size: 10, ref: "f_abcdefghij123456" } }));
    await until(() => sent.length >= 1);
    const all = JSON.stringify(sent);
    expect(sent[0]!.msg).toMatchObject({ title: "Download finished", body: "A download finished on Home PC.", data: { type: "download_finished", pcId: pcStd } });
    expect(all).not.toContain("tax-return");
    expect(all).not.toContain("f_abcdefghij123456");
    ws.close();
  });

  it("a dead token is removed; a transient failure keeps it", async () => {
    outcome = "error";
    await app.inject({ method: "POST", url: `/pcs/${pcStd}/commands`, headers: h(tok1), payload: { action: "system.lock", args: {} } });
    await new Promise((r) => setTimeout(r, 300));
    expect((await pool.query("SELECT count(*)::int c FROM push_devices WHERE token=$1", [T1])).rows[0].c).toBe(1);
    outcome = "invalid_token";
    await app.inject({ method: "POST", url: `/pcs/${pcStd}/commands`, headers: h(tok1), payload: { action: "system.lock", args: {} } });
    await until(async () => (await pool.query("SELECT count(*)::int c FROM push_devices WHERE token=$1", [T1])).rows[0].c === 0);
    outcome = "ok";
  });

  it("a push failure never breaks the request", async () => {
    await reg(tok1, T1);
    const boom = buildApp({ pool, jwtSecret: "u".repeat(40), rateLimitMax: 1000, approvalSigningKey: generateSigningKey().privateKeyB64, aiProvider: undefined,
      pushSender: { send: async () => { throw new Error("fcm down"); } } });
    const r = await boom.inject({ method: "POST", url: `/pcs/${pcStd}/commands`, headers: h(tok1), payload: { action: "system.lock", args: {} } });
    expect(r.statusCode).toBe(202);
    await boom.close();
  });
});
