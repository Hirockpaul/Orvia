import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import http from "node:http";
import type pg from "pg";
import { buildApp } from "../src/app.js";
import { KeyBox } from "../src/ai/keybox.js";
import { isPrivateIp, makeSafeFetch, validateBaseUrl } from "../src/ai/ssrf.js";
import { AnthropicProvider } from "../src/ai/anthropic.js";
import { OpenAiCompatProvider } from "../src/ai/openai.js";
import { newDevice, makeSchema } from "./helpers.js";

const KEY = "sk-user-SECRET-KEY-9876";
const plan = JSON.stringify({ steps: [{ action: "system.lock", args: {} }] });
const oai = (text: string, finish = "stop") => new Response(JSON.stringify({ choices: [{ finish_reason: finish, message: { content: text } }] }), { status: 200 });
const claude = (text: string, stop = "end_turn") => new Response(JSON.stringify({ stop_reason: stop, content: [{ type: "text", text }] }), { status: 200 });
const gem = (text: string) => new Response(JSON.stringify({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }] }), { status: 200 });

describe("SSRF guards", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254", "[::1]", "garbage", ""])("private: %s", (ip) =>
    expect(isPrivateIp(ip)).toBe(true));
  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "172.15.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("public: %s", (ip) => expect(isPrivateIp(ip)).toBe(false));

  it.each(["http://api.openai.com/v1", "https://localhost/v1", "https://127.0.0.1/v1", "https://[::1]/v1", "https://169.254.169.254/latest",
    "https://user:pass@api.example.com/v1", "https://api.example.com/v1?x=1", "https://api.example.com/v1#f", "ftp://x.com", "not a url",
    "https://foo.internal/v1", "https://printer.local/v1", "https://a.localhost/v1", "https://" + "a".repeat(250) + ".com"])("rejects %s", (u) =>
    expect(validateBaseUrl(u)).toBeNull());
  it("accepts and normalises public https URLs", () => {
    expect(validateBaseUrl("https://api.groq.com/openai/v1/")).toBe("https://api.groq.com/openai/v1");
    expect(validateBaseUrl("https://openrouter.ai/api/v1")).toBe("https://openrouter.ai/api/v1");
  });
  it("private/http URLs are only allowed with the explicit dev switch", () => {
    expect(validateBaseUrl("http://127.0.0.1:11434/v1", true)).toBe("http://127.0.0.1:11434/v1");
    expect(validateBaseUrl("http://127.0.0.1:11434/v1", false)).toBeNull();
  });

  it("the guarded fetch refuses localhost even when the URL looks fine, and never follows redirects", async () => {
    let hits = 0;
    const srv = http.createServer((_q, r) => { hits++; r.writeHead(302, { location: "http://169.254.169.254/" }); r.end(); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    await expect(makeSafeFetch(false)(`http://127.0.0.1:${port}/x`)).rejects.toThrow();
    await expect(makeSafeFetch(false)(`https://localhost:${port}/x`)).rejects.toThrow();
    expect(hits).toBe(0);                                                          // never even connected
    const r = await makeSafeFetch(true)(`http://127.0.0.1:${port}/x`);             // dev switch on: connects, but a redirect is just a status
    expect(r.status).toBe(302);
    expect(hits).toBe(1);
    srv.close();
  });

  it("a hostname that resolves to a private address is blocked at connect time", async () => {
    await expect(makeSafeFetch(false)("https://localtest.me/")).rejects.toThrow(); // public DNS name that points at 127.0.0.1 (or no network: still rejected)
  });
});

describe("key encryption", () => {
  const box = new KeyBox({ jwtSecret: "j".repeat(40) });
  it("round-trips, is random per seal, and never contains the plaintext", () => {
    const a = box.seal(KEY, "user-1"), b = box.seal(KEY, "user-1");
    expect(box.open(a, "user-1")).toBe(KEY);
    expect(a.equals(b)).toBe(false);
    expect(a.toString("latin1")).not.toContain("SECRET");
  });
  it("is bound to the user, tamper-proof, and tied to the master key", () => {
    const a = box.seal(KEY, "user-1");
    expect(box.open(a, "user-2")).toBeNull();                                         // row copied to another user
    const t = Buffer.from(a); t[t.length - 1]! ^= 1;
    expect(box.open(t, "user-1")).toBeNull();
    expect(new KeyBox({ jwtSecret: "k".repeat(40) }).open(a, "user-1")).toBeNull();   // different master secret
    expect(box.open(Buffer.from("short"), "user-1")).toBeNull();
    expect(() => new KeyBox({ masterKeyB64: "AAAA", jwtSecret: "x" })).toThrow();
  });
});

describe("provider adapters", () => {
  const req = { system: "s", user: "lock my pc" };
  const mk = (h: (u: string, i: RequestInit) => Response) => { const calls: { url: string; init: RequestInit }[] = []; return { calls, f: (async (u: string, i: RequestInit) => { calls.push({ url: u, init: i }); return h(u, i); }) as unknown as typeof fetch }; };
  const code = async (p: Promise<unknown>) => { try { await p; return "none"; } catch (e) { return (e as { code?: string }).code ?? "other"; } };

  it("OpenAI-compatible: URL, bearer header, JSON mode, result", async () => {
    const { f, calls } = mk(() => oai(plan));
    const p = new OpenAiCompatProvider({ apiKey: KEY, model: "llama-3.3-70b", baseUrl: "https://api.groq.com/openai/v1", fetchImpl: f });
    expect(await p.generateJson(req)).toBe(plan);
    expect(calls[0]!.url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body).toMatchObject({ model: "llama-3.3-70b", temperature: 0, response_format: { type: "json_object" } });
    expect(body.tools).toBeUndefined();
    expect(JSON.stringify(calls[0]!.url)).not.toContain(KEY);
  });
  it.each([
    ["429", () => new Response("x", { status: 429 }), "rate_limited"], ["500", () => new Response(KEY, { status: 500 }), "provider_error"],
    ["cut off", () => oai("{", "length"), "bad_response"], ["filtered", () => oai("x", "content_filter"), "blocked"],
    ["no choices", () => new Response('{"choices":[]}', { status: 200 }), "bad_response"], ["not json", () => new Response("<html>", { status: 200 }), "bad_response"],
  ])("OpenAI-compatible maps %s", async (_n, h, expected) => {
    const p = new OpenAiCompatProvider({ apiKey: KEY, model: "m", baseUrl: "https://x.example/v1", fetchImpl: mk(h).f });
    expect(await code(p.generateJson(req))).toBe(expected);
  });
  it("Anthropic: headers and result, cut-off and refusal handled", async () => {
    const { f, calls } = mk(() => claude(plan));
    expect(await new AnthropicProvider({ apiKey: KEY, fetchImpl: f }).generateJson(req)).toBe(plan);
    expect(calls[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(calls[0]!.init.headers).toMatchObject({ "x-api-key": KEY, "anthropic-version": "2023-06-01" });
    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({ system: "s", temperature: 0, messages: [{ role: "user", content: "lock my pc" }] });
    expect(await code(new AnthropicProvider({ apiKey: KEY, fetchImpl: mk(() => claude("{", "max_tokens")).f }).generateJson(req))).toBe("bad_response");
    expect(await code(new AnthropicProvider({ apiKey: KEY, fetchImpl: mk(() => claude("x", "refusal")).f }).generateJson(req))).toBe("blocked");
    expect(await code(new AnthropicProvider({ apiKey: KEY, fetchImpl: mk(() => new Response("no", { status: 401 })).f }).generateJson(req))).toBe("provider_error");
  });
});

describe("provider presets", () => {
  it("every preset is acceptable to the server's own rules (so the picker can never offer something that fails)", async () => {
    const { PRESETS } = await import("../src/ai/presets.js");
    const { buildProvider } = await import("../src/ai/user.js");
    for (const p of PRESETS.filter((x) => x.id !== "custom")) {
      expect(() => buildProvider({ provider: p.provider, model: p.suggestedModel, baseUrl: p.baseUrl ?? null, apiKey: "k".repeat(20) }, { fetchImpl: fetch })).not.toThrow();
      expect(p.keyUrl.startsWith("https://")).toBe(true);
    }
    expect(PRESETS.map((p) => p.id)).toEqual(expect.arrayContaining(["gemini", "anthropic", "openai", "groq"]));
  });
});

describe("in-app AI settings (no key in the server environment)", () => {
  let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>, t1: string, t2: string, pc: string;
  let upstream: (url: string, init: RequestInit) => Response = () => oai(plan);
  const seen: { url: string; init: RequestInit }[] = [];
  const h = (t: string) => ({ authorization: `Bearer ${t}` });
  beforeAll(async () => {
    delete process.env.GEMINI_API_KEY;
    ({ pool, drop } = await makeSchema("aiset"));
    const aiFetch = (async (u: string, i: RequestInit) => { seen.push({ url: u, init: i }); return upstream(u, i); }) as unknown as typeof fetch;
    app = buildApp({ pool, jwtSecret: "s".repeat(40), rateLimitMax: 1000, approvalSigningKey: "", aiFetch });
    const mk = async (email: string) => {
      const c = { email, password: "a-long-password-1" };
      const r = await app.inject({ method: "POST", url: "/auth/register", payload: c });
      return { id: r.json().id as string, token: (await app.inject({ method: "POST", url: "/auth/login", payload: c })).json().token as string };
    };
    const u1 = await mk("s1@x.io"), u2 = await mk("s2@x.io"); t1 = u1.token; t2 = u2.token;
    pc = (await pool.query(`INSERT INTO pcs(user_id,name,access_level,device_pubkey) VALUES($1,'a','standard',$2) RETURNING id`, [u1.id, newDevice().publicKeyB64])).rows[0].id;
  });
  afterAll(async () => { await app.close(); await drop(); });
  const put = (t: string, body: object) => app.inject({ method: "PUT", url: "/ai/settings", headers: h(t), payload: body });
  const get = (t: string) => app.inject({ method: "GET", url: "/ai/settings", headers: h(t) });
  const planIt = (t: string, goal = "tidy my desktop") => app.inject({ method: "POST", url: `/pcs/${pc}/plan`, headers: h(t), payload: { goal } });

  it("starts disconnected: the cheap path works, other goals say 'not configured'", async () => {
    expect((await get(t1)).json()).toEqual({ connected: false });
    expect((await planIt(t1, "lock my pc")).statusCode).toBe(201);
    const r = await planIt(t1);
    expect(r.statusCode).toBe(503);
    expect(r.json().reason).toBe("not_configured");
  });

  it("lists the provider presets for the app (login required)", async () => {
    expect((await app.inject({ method: "GET", url: "/ai/providers" })).statusCode).toBe(401);
    const r = await app.inject({ method: "GET", url: "/ai/providers", headers: h(t1) });
    expect(r.json().items.map((p: { id: string }) => p.id)).toContain("anthropic");
  });

  it("requires login", async () => {
    expect((await app.inject({ method: "GET", url: "/ai/settings" })).statusCode).toBe(401);
    expect((await app.inject({ method: "PUT", url: "/ai/settings", payload: {} })).statusCode).toBe(401);
  });

  it("connect an OpenAI-compatible AI: the planner uses THAT user's key, never anyone else's", async () => {
    expect((await put(t1, { provider: "openai", model: "gpt-4o-mini", apiKey: KEY })).statusCode).toBe(204);
    const g = (await get(t1)).json();
    expect(g).toEqual({ connected: true, provider: "openai", model: "gpt-4o-mini", baseUrl: "https://api.openai.com/v1", keyHint: "9876" });
    expect(JSON.stringify(g)).not.toContain("SECRET");                                     // the key is never returned

    seen.length = 0;
    const r = await planIt(t1);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ source: "ai", steps: [{ action: "system.lock" }] });
    expect(seen[0]!.url).toBe("https://api.openai.com/v1/chat/completions");
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);

    seen.length = 0;
    expect((await get(t2)).json()).toEqual({ connected: false });                         // user 2 has nothing
    expect((await app.inject({ method: "POST", url: `/pcs/${pc}/plan`, headers: h(t2), payload: { goal: "tidy" } })).statusCode).toBe(404); // not their PC anyway
    expect(seen).toHaveLength(0);
  });

  it("the key is stored encrypted and appears in no log or audit entry", async () => {
    const row = (await pool.query("SELECT key_enc, key_hint FROM ai_settings")).rows[0];
    expect(Buffer.from(row.key_enc).toString("latin1")).not.toContain("SECRET");
    expect(row.key_hint).toBe("9876");
    const audit = JSON.stringify((await pool.query("SELECT detail_json FROM audit_log WHERE event LIKE 'ai.%'")).rows);
    expect(audit).not.toContain("SECRET");
    expect(audit).toContain("openai");
  });

  it("change the model without re-entering the key; the saved key keeps working", async () => {
    expect((await put(t1, { provider: "openai", model: "gpt-4o" })).statusCode).toBe(204);
    seen.length = 0; await planIt(t1);
    expect(JSON.parse(seen[0]!.init.body as string).model).toBe("gpt-4o");
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect((await put(t2, { provider: "openai", model: "gpt-4o" })).statusCode).toBe(400); // no saved key to keep
  });

  it("switch to Anthropic and Gemini", async () => {
    upstream = () => claude(plan);
    expect((await put(t1, { provider: "anthropic", model: "claude-haiku-5-5", apiKey: KEY })).statusCode).toBe(204);
    seen.length = 0; expect((await planIt(t1)).statusCode).toBe(201);
    expect(seen[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    upstream = () => gem(plan);
    expect((await put(t1, { provider: "gemini", model: "gemini-2.5-flash", apiKey: KEY })).statusCode).toBe(204);
    seen.length = 0; expect((await planIt(t1)).statusCode).toBe(201);
    expect(seen[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
    upstream = () => oai(plan);
  });

  it.each([
    ["URL pointing at the cloud metadata service", { provider: "openai", model: "m", baseUrl: "https://169.254.169.254/v1", apiKey: KEY }],
    ["localhost URL", { provider: "openai", model: "m", baseUrl: "https://localhost:5433/v1", apiKey: KEY }],
    ["plain http", { provider: "openai", model: "m", baseUrl: "http://api.example.com/v1", apiKey: KEY }],
    ["base URL on a non-openai provider", { provider: "gemini", model: "gemini-2.5-flash", baseUrl: "https://evil.example", apiKey: KEY }],
    ["model name that would escape the URL", { provider: "gemini", model: "x/../../y?key=1", apiKey: KEY }],
    ["unknown provider", { provider: "skynet", model: "m", apiKey: KEY }],
    ["extra field", { provider: "openai", model: "m", apiKey: KEY, admin: true }],
    ["short key", { provider: "openai", model: "m", apiKey: "abc" }],
    ["key with spaces/newlines", { provider: "openai", model: "m", apiKey: "sk-abc def\nxyz" }],
    ["empty model", { provider: "openai", model: "  ", apiKey: KEY }],
  ])("rejects %s", async (_n, body) => {
    const r = await put(t1, body);
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toContain("SECRET");
  });

  it("test endpoint: ok, or the reason it failed; never the key", async () => {
    expect((await app.inject({ method: "POST", url: "/ai/settings/test", headers: h(t2) })).statusCode).toBe(409);
    await put(t1, { provider: "openai", model: "gpt-4o-mini", apiKey: KEY });   // earlier test left Gemini connected
    upstream = () => oai('{"unsupported":true}');
    expect((await app.inject({ method: "POST", url: "/ai/settings/test", headers: h(t1) })).json()).toEqual({ ok: true });
    upstream = () => new Response("bad key " + KEY, { status: 401 });
    const bad = await app.inject({ method: "POST", url: "/ai/settings/test", headers: h(t1) });
    expect(bad.json()).toEqual({ ok: false, reason: "provider_error", httpStatus: 401 });   // the status number only, never the body
    expect(bad.body).not.toContain("SECRET");
    upstream = () => oai(plan);
  });

  it("an AI outage while planning is a clean 503 and creates nothing", async () => {
    upstream = () => new Response("x", { status: 500 });
    const before = (await pool.query("SELECT count(*)::int c FROM tasks")).rows[0].c;
    const r = await planIt(t1);
    expect(r.statusCode).toBe(503);
    expect(r.body).not.toContain("SECRET");
    expect((await pool.query("SELECT count(*)::int c FROM tasks")).rows[0].c).toBe(before);
    upstream = () => oai(plan);
  });

  it("disconnect removes the key", async () => {
    expect((await app.inject({ method: "DELETE", url: "/ai/settings", headers: h(t1) })).statusCode).toBe(204);
    expect((await get(t1)).json()).toEqual({ connected: false });
    expect((await pool.query("SELECT count(*)::int c FROM ai_settings")).rows[0].c).toBe(0);
    expect((await planIt(t1)).json().reason).toBe("not_configured");
  });

  it("a key row copied to another user cannot be used (bound to the user id)", async () => {
    await put(t1, { provider: "openai", model: "m", apiKey: KEY });
    const u2 = (await pool.query("SELECT id FROM users WHERE email='s2@x.io'")).rows[0].id;
    await pool.query("INSERT INTO ai_settings(user_id,provider,model,base_url,key_enc,key_hint) SELECT $1,provider,model,base_url,key_enc,key_hint FROM ai_settings", [u2]);
    expect((await app.inject({ method: "POST", url: "/ai/settings/test", headers: h(t2) })).statusCode).toBe(409);
  });
});
