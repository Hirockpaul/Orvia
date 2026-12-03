import { describe, it, expect } from "vitest";
import { GeminiProvider, AiError, providerFromEnv } from "../src/ai/index.js";

const KEY = "AIza-SECRET-KEY-123";
const ok = (text: string, extra: object = {}) =>
  new Response(JSON.stringify({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }], ...extra }), { status: 200 });

function provider(handler: (url: string, init: RequestInit) => Response | Promise<Response>, o: object = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return handler(url, init); }) as unknown as typeof fetch;
  return { p: new GeminiProvider({ apiKey: KEY, fetchImpl, ...o }), calls };
}
const code = async (p: Promise<unknown>) => { try { await p; return "no error"; } catch (e) { return e instanceof AiError ? e.code : "other"; } };
const req = { system: "sys", user: "send my resume" };

describe("Gemini adapter", () => {
  it("returns the model text and sends the goal as data", async () => {
    const { p, calls } = provider(() => ok('{"steps":[]}'));
    expect(await p.generateJson(req)).toBe('{"steps":[]}');
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.contents[0].parts[0].text).toBe("send my resume");
    expect(body.systemInstruction.parts[0].text).toBe("sys");
    expect(body.generationConfig).toMatchObject({ temperature: 0, responseMimeType: "application/json" });
    expect(body.tools).toBeUndefined();
  });

  it("puts the key in a header, never in the URL", async () => {
    const { p, calls } = provider(() => ok("{}"));
    await p.generateJson(req);
    expect(calls[0].url).not.toContain(KEY);
    expect((calls[0].init.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
    expect(calls[0].url.startsWith("https://generativelanguage.googleapis.com/")).toBe(true);
    expect(calls[0].init.redirect).toBe("error");
  });

  it("truncates very long goals", async () => {
    const { p, calls } = provider(() => ok("{}"));
    await p.generateJson({ system: "s", user: "x".repeat(50_000) });
    expect(JSON.parse(calls[0].init.body as string).contents[0].parts[0].text.length).toBe(4000);
  });

  it.each([
    ["429", () => new Response("quota " + KEY, { status: 429 }), "rate_limited"],
    ["500", () => new Response("boom " + KEY, { status: 500 }), "provider_error"],
    ["401", () => new Response("bad key", { status: 401 }), "provider_error"],
    ["not json", () => new Response("<html>", { status: 200 }), "bad_response"],
    ["wrong shape", () => new Response(JSON.stringify({ candidates: "x" }), { status: 200 }), "bad_response"],
    ["no candidates", () => new Response("{}", { status: 200 }), "bad_response"],
    ["empty text", () => ok("   "), "bad_response"],
    ["cut off (MAX_TOKENS)", () => new Response(JSON.stringify({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: '{"ste' }] } }] }), { status: 200 }), "bad_response"],
    ["safety stop", () => new Response(JSON.stringify({ candidates: [{ finishReason: "SAFETY" }] }), { status: 200 }), "blocked"],
    ["prompt blocked", () => new Response(JSON.stringify({ promptFeedback: { blockReason: "OTHER" } }), { status: 200 }), "blocked"],
    ["huge output", () => ok("a".repeat(30_000)), "bad_response"],
  ])("maps %s to a clean error code", async (_n, h, expected) => {
    const { p } = provider(h);
    expect(await code(p.generateJson(req))).toBe(expected);
  });

  it("errors never contain the key or the provider body", async () => {
    const { p } = provider(() => new Response("secret body " + KEY, { status: 500 }));
    const e = await p.generateJson(req).catch((x) => x);
    expect(JSON.stringify([e.message, e.stack?.split("\n")[0], e.code])).not.toContain(KEY);
    expect(e.message).toBe("provider_error");
  });

  it("times out and maps network failures", async () => {
    const slow = provider((_u, init) => new Promise<Response>((_r, rej) => init.signal!.addEventListener("abort", () => rej(init.signal!.reason))), { timeoutMs: 50 });
    expect(await code(slow.p.generateJson(req))).toBe("timeout");
    const down = provider(() => { throw new TypeError("fetch failed"); });
    expect(await code(down.p.generateJson(req))).toBe("provider_error");
  });

  it("refuses an empty key and an unsafe model name", () => {
    expect(() => new GeminiProvider({ apiKey: "  " })).toThrow("not_configured");
    expect(() => new GeminiProvider({ apiKey: KEY, model: "x/../../evil?key=1" })).toThrow("not_configured");
  });
});

describe("providerFromEnv (BYOK)", () => {
  it("needs GEMINI_API_KEY and only knows gemini for now", () => {
    expect(() => providerFromEnv({})).toThrow("not_configured");
    expect(() => providerFromEnv({ AI_PROVIDER: "openai", GEMINI_API_KEY: KEY })).toThrow("not_configured");
    expect(providerFromEnv({ GEMINI_API_KEY: KEY }).name).toBe("gemini");
  });
});
