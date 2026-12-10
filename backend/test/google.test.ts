import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import pg from "pg";
import { SignJWT, generateKeyPair, createLocalJWKSet, exportJWK } from "jose";
import { buildApp } from "../src/app.js";
import { makeGoogleVerifier } from "../src/google.js";
import { hashPassword } from "../src/password.js";
import { makeSchema } from "./helpers.js";

const CLIENT = "123-web.apps.googleusercontent.com";
let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>, closedApp: ReturnType<typeof buildApp>;
let priv: CryptoKey, otherPriv: CryptoKey;

async function token(over: { aud?: string; iss?: string; email?: string; verified?: boolean; exp?: string; key?: CryptoKey; kid?: string } = {}) {
  return new SignJWT({ email: over.email ?? "owner@example.com", email_verified: over.verified ?? true })
    .setProtectedHeader({ alg: "RS256", kid: over.kid ?? "k1" }).setSubject("g-sub-1")
    .setIssuer(over.iss ?? "https://accounts.google.com").setAudience(over.aud ?? CLIENT)
    .setIssuedAt().setExpirationTime(over.exp ?? "5m").sign(over.key ?? priv);
}

beforeAll(async () => {
  const kp = await generateKeyPair("RS256"), other = await generateKeyPair("RS256");
  priv = kp.privateKey; otherPriv = other.privateKey;
  const jwk = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const verifier = makeGoogleVerifier([CLIENT], createLocalJWKSet({ keys: [jwk] }));
  ({ pool, drop } = await makeSchema("google"));
  app = buildApp({ pool, jwtSecret: "x".repeat(40), rateLimitMax: 1000, googleVerifier: verifier });
  closedApp = buildApp({ pool, jwtSecret: "x".repeat(40), rateLimitMax: 1000, googleVerifier: verifier });
  await app.ready(); await closedApp.ready();
  await pool.query("INSERT INTO users(email, password_hash) VALUES ($1,$2)", ["owner@example.com", await hashPassword("irrelevant-password")]);
});
afterAll(async () => { await app.close(); await closedApp.close(); await drop(); });

const go = (a: typeof app, idToken: unknown) => a.inject({ method: "POST", url: "/auth/google", payload: { idToken } as object });
const users = async () => Number((await pool.query("SELECT count(*) FROM users")).rows[0].count);

describe("POST /auth/google", () => {
  it("signs in the existing account whose email Google verified", async () => {
    const r = await go(app, await token());
    expect(r.statusCode).toBe(200);
    expect(r.json().token).toBeTruthy();
    const me = await app.inject({ method: "GET", url: "/me", headers: { authorization: `Bearer ${r.json().token}` } });
    expect(me.json().email).toBe("owner@example.com");
  });
  it.each([
    ["signed with someone else's key", () => token({ key: otherPriv })],
    ["made for another app (wrong audience)", () => token({ aud: "999-other.apps.googleusercontent.com" })],
    ["wrong issuer", () => token({ iss: "https://evil.example.com" })],
    ["expired", () => token({ exp: "-1m" })],
    ["email not verified by Google", () => token({ verified: false })],
    ["unknown key id", () => token({ kid: "nope" })],
  ])("refuses a token %s", async (_n, make) => {
    const r = await go(app, await make());
    expect(r.statusCode).toBe(401);
    expect(r.json().token).toBeUndefined();
  });
  it("refuses garbage, an unsigned (alg none) token, and an oversized body", async () => {
    expect((await go(app, "not-a-token-at-all-not-a-token")).statusCode).toBe(401);
    const none = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ iss: "https://accounts.google.com", aud: CLIENT, email: "owner@example.com", email_verified: true, exp: 9999999999 })).toString("base64url")}.`;
    expect((await go(app, none)).statusCode).toBe(401);
    expect((await go(app, "a".repeat(5000))).statusCode).toBe(401);
    expect((await go(app, 12345)).statusCode).toBe(401);
  });
  it("never creates an account while sign-up is closed", async () => {
    process.env.PALMDECK_REGISTRATION = "closed";
    try {
      const before = await users();
      const r = await go(closedApp, await token({ email: "stranger@example.com" }));
      expect(r.statusCode).toBe(403);
      expect(await users()).toBe(before);
    } finally { delete process.env.PALMDECK_REGISTRATION; }
  });
  it("creates a Google-only account while sign-up is open, and that account cannot use a password", async () => {
    const r = await go(app, await token({ email: "New.Person@Example.com" }));
    expect(r.statusCode).toBe(200);
    const row = (await pool.query("SELECT id FROM users WHERE email='new.person@example.com'")).rows[0];
    expect(row).toBeTruthy();
    const pw = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "new.person@example.com", password: "anything-at-all-123" } });
    expect(pw.statusCode).toBe(401);
  });
  it("is off (404) when the server has no Google client id", async () => {
    const off = buildApp({ pool, jwtSecret: "x".repeat(40), rateLimitMax: 1000 });
    await off.ready();
    expect((await go(off, await token())).statusCode).toBe(404);
    await off.close();
  });
});
