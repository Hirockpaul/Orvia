import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import type pg from "pg";
import { buildApp } from "../src/app.js";
import type { AiProvider } from "../src/ai/provider.js";
import { quickPlan } from "../src/ai/quick.js";
import { newDevice, makeSchema } from "./helpers.js";

const one = (g: string) => quickPlan(g)?.steps;

describe("quickPlan (no AI)", () => {
  it.each(["lock", "Lock my PC", "please lock the computer", "lock it.", "LOCK THIS LAPTOP!", "lock screen"])("lock: %s", (g) =>
    expect(one(g)).toEqual([{ action: "system.lock", args: {} }]));

  it.each([
    ["shutdown now", 0], ["shut down my pc in 30 seconds", 30], ["power off the computer in 5 minutes", 300],
    ["turn off the laptop in 1 hour", 3600], ["shutdown in 10 mins", 600], ["shut down in 45s", 45], ["shutdown in 1 hr", 3600],
  ])("shutdown: %s -> %s s", (g, d) => expect(one(g)).toEqual([{ action: "system.shutdown", args: { delaySeconds: d } }]));

  it("a bare 'shut down' uses the 60 s default, never instant", () =>
    expect(one("shut down my pc")).toEqual([{ action: "system.shutdown", args: { delaySeconds: 60 } }]));

  it.each([["close chrome", "chrome.exe"], ["Quit Spotify", "Spotify.exe"], ["please close Google Chrome", "chrome.exe"]])("close app: %s", (g, p) =>
    expect(one(g)).toEqual([{ action: "app.close", args: { processName: p } }]));

  it.each(["tell me when the download finishes", "notify me once my download is done", "Tell me when downloads complete."])("watch: %s", (g) =>
    expect(one(g)).toEqual([{ action: "watch.download", args: { timeoutMinutes: 60 } }]));

  it.each([
    "don't lock my pc", "do not shut down", "lock the door", "lock my pc and delete everything", "shutdown in 3 hours", "turn off the laptop in 2 hours",   // over the 1 h cap -> AI path
    "shut down in 99999 seconds", "shutdown in -5 seconds", "shutdown now; calc", "close chrome.exe && calc", "close lsass",
    "close explorer", "restart my pc", "unlock", "lock lock", "I think we should lock it later", "close chrome and firefox",
    "send my resume", "delete old files", "", "   ", "lock\nshutdown", "cancel the shutdown",
  ])("does NOT match (goes to the AI path): %j", (g) => expect(quickPlan(g)).toBeNull());

  it("never matches long or odd input", () => {
    expect(quickPlan("lock " + "my pc ".repeat(200))).toBeNull();
    expect(quickPlan("loсk my pc")).toBeNull(); // Cyrillic 'с'
  });
});

describe("POST /pcs/:id/plan: cheap path", () => {
  let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>, token: string, pcStd: string, pcBasic: string;
  let aiCalls = 0;
  const ai: AiProvider = { name: "fake", generateJson: async () => { aiCalls++; return '{"unsupported":true}'; } };
  beforeAll(async () => {
    ({ pool, drop } = await makeSchema("quick"));
    app = buildApp({ pool, jwtSecret: "q".repeat(40), rateLimitMax: 1000, aiProvider: ai, approvalSigningKey: "" });
    const c = { email: "q@x.io", password: "a-long-password-1" };
    const u = (await app.inject({ method: "POST", url: "/auth/register", payload: c })).json();
    token = (await app.inject({ method: "POST", url: "/auth/login", payload: c })).json().token;
    const pc = async (lvl: string, n: string) => (await pool.query(`INSERT INTO pcs(user_id,name,access_level,device_pubkey) VALUES($1,$2,$3,$4) RETURNING id`, [u.id, n, lvl, newDevice().publicKeyB64])).rows[0].id as string;
    pcStd = await pc("standard", "a"); pcBasic = await pc("basic", "b");
  });
  afterAll(async () => { await app.close(); await drop(); });
  const post = (id: string, goal: string) => app.inject({ method: "POST", url: `/pcs/${id}/plan`, headers: { authorization: `Bearer ${token}` }, payload: { goal } });

  it("answers 'lock my pc' without calling the AI, and still needs approval", async () => {
    const r = await post(pcStd, "lock my pc");
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ source: "quick", decision: "ask", steps: [{ action: "system.lock", card: "Lock this PC" }] });
    expect(aiCalls).toBe(0);
  });

  it("policy still applies on the cheap path", async () => {
    const r = await post(pcBasic, "shutdown now");
    expect(r.statusCode).toBe(403);
    expect(r.json().steps[0].reason).toBe("requires_standard_access");
  });

  it("anything else goes to the AI", async () => {
    const r = await post(pcStd, "lock the door");
    expect(aiCalls).toBe(1);
    expect(r.statusCode).toBe(422);
  });

  it("works with no AI configured at all, and says so for other goals", async () => {
    const old = process.env.GEMINI_API_KEY; delete process.env.GEMINI_API_KEY;
    const noAi = buildApp({ pool, jwtSecret: "q".repeat(40), rateLimitMax: 1000, approvalSigningKey: "" });
    if (old) process.env.GEMINI_API_KEY = old;
    const post2 = (goal: string) => noAi.inject({ method: "POST", url: `/pcs/${pcStd}/plan`, headers: { authorization: `Bearer ${token}` }, payload: { goal } });
    expect((await post2("lock my pc")).statusCode).toBe(201);
    const r = await post2("find my resume");
    expect(r.statusCode).toBe(503);
    expect(r.json().reason).toBe("not_configured");
    await noAi.close();
  });
});
