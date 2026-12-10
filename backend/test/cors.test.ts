import { describe, it, expect, afterAll } from "vitest";
import { buildApp } from "../src/app.js";

describe("CORS (browser preview only)", () => {
  const apps: ReturnType<typeof buildApp>[] = [];
  const mk = (corsOrigins?: string[]) => { const a = buildApp({ corsOrigins }); apps.push(a); return a; };
  afterAll(async () => { await Promise.all(apps.map((a) => a.close())); });

  it("is OFF by default: no CORS headers at all", async () => {
    delete process.env.PALMDECK_CORS_ORIGINS;
    const r = await mk().inject({ method: "GET", url: "/health", headers: { origin: "http://localhost:8082" } });
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
  });
  it("allows exactly the listed origins, with Vary", async () => {
    const a = mk(["http://localhost:8082"]);
    const ok = await a.inject({ method: "GET", url: "/health", headers: { origin: "http://localhost:8082" } });
    expect(ok.headers["access-control-allow-origin"]).toBe("http://localhost:8082");
    expect(ok.headers.vary).toContain("Origin");
    for (const bad of ["http://localhost:8083", "https://localhost:8082", "http://evil.example", "null", "http://localhost:8082.evil.example"]) {
      const r = await a.inject({ method: "GET", url: "/health", headers: { origin: bad } });
      expect(r.headers["access-control-allow-origin"], bad).toBeUndefined();
    }
  });
  it("answers the browser's preflight, only for an allowed origin", async () => {
    const a = mk(["http://localhost:8082"]);
    const pre = await a.inject({ method: "OPTIONS", url: "/auth/login", headers: { origin: "http://localhost:8082", "access-control-request-method": "POST" } });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers["access-control-allow-headers"]).toBe("authorization, content-type");
    expect(pre.headers["access-control-expose-headers"]).toBe("x-palmdeck-sha256");   // the app reads it to check downloads
    expect(pre.headers["access-control-allow-methods"]).toContain("PUT");
    const evil = await a.inject({ method: "OPTIONS", url: "/auth/login", headers: { origin: "http://evil.example" } });
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
  });
  it("never accepts a wildcard or malformed entry", async () => {
    const a = mk(["*", "http://*.example.com", "localhost:8082", "http://x.example/path", ""]);
    const r = await a.inject({ method: "GET", url: "/health", headers: { origin: "http://anything.example.com" } });
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    expect(r.headers.vary).toBeUndefined();   // no allowlist at all -> hook not even installed
  });
});
