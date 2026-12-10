import { describe, it, expect, afterEach } from "vitest";
import { buildApp } from "../src/app.js";

describe("GET /health registration flag", () => {
  const saved = process.env.PALMDECK_REGISTRATION;
  afterEach(() => { if (saved === undefined) delete process.env.PALMDECK_REGISTRATION; else process.env.PALMDECK_REGISTRATION = saved; });

  it("says whether sign-up is open, and nothing else about the server", async () => {
    const app = buildApp();
    delete process.env.PALMDECK_REGISTRATION;
    const open = await app.inject({ method: "GET", url: "/health" });
    expect(open.json()).toMatchObject({ status: "ok", registration: "open" });
    process.env.PALMDECK_REGISTRATION = "closed";
    const closed = await app.inject({ method: "GET", url: "/health" });
    expect(closed.json()).toMatchObject({ status: "ok", registration: "closed" });
    expect(Object.keys(closed.json()).sort()).toEqual(["google", "registration", "service", "status"]);
    await app.close();
  });
});
