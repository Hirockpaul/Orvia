import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import type pg from "pg";
import { buildApp } from "../src/app.js";
import { makeSchema } from "./helpers.js";

let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>;
const creds = { email: "r@x.io", password: "a-long-password-1" };
const login = async () => (await app.inject({ method: "POST", url: "/auth/login", payload: creds })).json() as { token: string; refreshToken: string };
const refresh = (refreshToken: string) => app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken } });
const me = (t: string) => app.inject({ method: "GET", url: "/me", headers: { authorization: `Bearer ${t}` } });

beforeAll(async () => {
  ({ pool, drop } = await makeSchema("refresh"));
  app = buildApp({ pool, jwtSecret: "r".repeat(40), rateLimitMax: 1000, approvalSigningKey: "" });
  await app.inject({ method: "POST", url: "/auth/register", payload: creds });
});
afterAll(async () => { await app.close(); await drop(); });

describe("refresh tokens", () => {
  it("login returns an access token and a refresh token; only a hash is stored", async () => {
    const l = await login();
    expect((await me(l.token)).statusCode).toBe(200);
    expect(l.refreshToken.length).toBeGreaterThanOrEqual(40);
    const rows = (await pool.query("SELECT token_hash FROM refresh_tokens")).rows;
    expect(JSON.stringify(rows)).not.toContain(l.refreshToken);
  });

  it("a refresh token works once and returns a new working pair", async () => {
    const l = await login();
    const r = await refresh(l.refreshToken);
    expect(r.statusCode).toBe(200);
    expect(r.json().refreshToken).not.toBe(l.refreshToken);
    expect((await me(r.json().token)).statusCode).toBe(200);
    expect((await refresh(r.json().refreshToken)).statusCode).toBe(200);          // chain continues
  });

  it("replaying an already-used token is refused AND kills the whole session (theft detection)", async () => {
    const l = await login();
    const next = (await refresh(l.refreshToken)).json();
    expect((await refresh(l.refreshToken)).statusCode).toBe(401);                 // attacker replays the old one
    expect((await refresh(next.refreshToken)).statusCode).toBe(401);              // the real phone is logged out too: forced re-login
    expect((await pool.query("SELECT count(*)::int c FROM audit_log WHERE event='auth.refresh_reuse'")).rows[0].c).toBeGreaterThan(0);
  });

  it("two simultaneous refreshes with the same token: exactly one wins", async () => {
    const l = await login();
    const [a, b] = await Promise.all([refresh(l.refreshToken), refresh(l.refreshToken)]);
    expect([a.statusCode, b.statusCode].filter((c) => c === 200)).toHaveLength(1);
  });

  it("rejects unknown, malformed, expired and cross-field input with the same 401", async () => {
    for (const bad of ["x".repeat(43), "short", "", "a".repeat(200)]) expect((await refresh(bad)).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken: "x".repeat(43), admin: true } })).statusCode).toBe(401);
    const l = await login();
    await pool.query("UPDATE refresh_tokens SET expires_at = now() - interval '1 second'");
    expect((await refresh(l.refreshToken)).statusCode).toBe(401);
  });

  it("logout ends the session; the refresh token stops working; always 204", async () => {
    const l = await login();
    expect((await app.inject({ method: "POST", url: "/auth/logout", payload: { refreshToken: l.refreshToken } })).statusCode).toBe(204);
    expect((await refresh(l.refreshToken)).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/auth/logout", payload: { refreshToken: "x".repeat(43) } })).statusCode).toBe(204);
    expect((await app.inject({ method: "POST", url: "/auth/logout", payload: {} })).statusCode).toBe(204);
  });

  it("one device logging out does not end another device's session", async () => {
    const a = await login(), b = await login();
    await app.inject({ method: "POST", url: "/auth/logout", payload: { refreshToken: a.refreshToken } });
    expect((await refresh(b.refreshToken)).statusCode).toBe(200);
  });
});
