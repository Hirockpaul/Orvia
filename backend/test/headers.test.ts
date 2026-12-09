import { describe, it, expect, afterEach } from "vitest";
import { buildApp } from "../src/app.js";

const apps: ReturnType<typeof buildApp>[] = [];
afterEach(async () => { for (const a of apps.splice(0)) await a.close(); });
const mk = () => { const a = buildApp(); apps.push(a); return a; };

describe("security headers on every response", () => {
  for (const [name, url] of [["a normal answer", "/health"], ["a 404", "/nope"]] as const) {
    it(name, async () => {
      const h = (await mk().inject({ method: "GET", url })).headers;
      expect(h["x-content-type-options"]).toBe("nosniff");
      expect(h["referrer-policy"]).toBe("no-referrer");
      expect(h["cache-control"]).toBe("no-store");
      expect(h["content-security-policy"]).toBe("default-src 'none'; frame-ancestors 'none'");
      expect(h["cross-origin-resource-policy"]).toBe("same-origin");
    });
  }
  it("a bad request body (400) carries them too", async () => {
    const a = mk();
    a.post("/echo", async (r) => r.body);
    const r = await a.inject({ method: "POST", url: "/echo", headers: { "content-type": "application/json" }, payload: "{bad" });
    expect(r.statusCode).toBe(400);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
  });
});
