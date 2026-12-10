import { describe, it, expect } from "vitest";
import { buildApp } from "../src/app.js";

describe("GET /health", () => {
  it("returns ok", async () => {
    const saved = process.env.PALMDECK_REGISTRATION; delete process.env.PALMDECK_REGISTRATION;
    const app = buildApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", service: "palmdeck-backend", registration: "open", google: "off" });
    if (saved !== undefined) process.env.PALMDECK_REGISTRATION = saved;
    await app.close();
  });

  it("404s unknown routes", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "GET", url: "/nope" });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});
