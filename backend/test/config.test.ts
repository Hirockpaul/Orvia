import { describe, it, expect } from "vitest";
import { generateSigningKey } from "../src/approvals.js";
import { checkProductionConfig } from "../src/config.js";
import { randomBytes } from "node:crypto";

const good = () => ({
  JWT_SECRET: randomBytes(32).toString("hex"),
  APPROVAL_SIGNING_KEY: generateSigningKey().privateKeyB64,
  AI_KEY_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  DATABASE_URL: "postgres://orvia:a-real-password@db:5432/orvia",
  PALMDECK_TRUST_PROXY: "1",
  PALMDECK_REGISTRATION: "closed",
  FCM_SERVICE_ACCOUNT_FILE: "/run/secrets/fcm.json",
});

describe("production config check", () => {
  it("accepts a complete, safe configuration", () => {
    expect(checkProductionConfig(good())).toEqual({ errors: [], warnings: [] });
  });

  it("refuses each unsafe or missing setting, with a message that says how to fix it", () => {
    const cases: [string, Record<string, string | undefined>, RegExp][] = [
      ["short JWT secret", { JWT_SECRET: "short" }, /JWT_SECRET/],
      ["placeholder JWT secret", { JWT_SECRET: "a".repeat(40) }, /placeholder/],
      ["no approval key", { APPROVAL_SIGNING_KEY: undefined }, /APPROVAL_SIGNING_KEY is not set/],
      ["garbage approval key", { APPROVAL_SIGNING_KEY: "not-a-key" }, /not a valid key/],
      ["no AI master key", { AI_KEY_ENCRYPTION_KEY: undefined }, /AI_KEY_ENCRYPTION_KEY is not set/],
      ["wrong-size AI master key", { AI_KEY_ENCRYPTION_KEY: Buffer.from("tiny").toString("base64") }, /32 bytes/],
      ["no database", { DATABASE_URL: undefined }, /DATABASE_URL is not set/],
      ["development database password", { DATABASE_URL: "postgres://orvia:orvia_dev_only@db/orvia" }, /development password/],
      ["no proxy hops", { PALMDECK_TRUST_PROXY: undefined }, /PALMDECK_TRUST_PROXY/],
      ["zero proxy hops", { PALMDECK_TRUST_PROXY: "0" }, /PALMDECK_TRUST_PROXY/],
      ["nonsense proxy hops", { PALMDECK_TRUST_PROXY: "lots" }, /PALMDECK_TRUST_PROXY/],
      ["private AI urls allowed", { PALMDECK_ALLOW_PRIVATE_AI_URLS: "1" }, /SSRF/],
    ];
    for (const [name, change, re] of cases) {
      const r = checkProductionConfig({ ...good(), ...change });
      expect(r.errors.some((e) => re.test(e)), name).toBe(true);
    }
  });

  it("the AI master key may not equal the login secret", () => {
    const g = good();
    const same = Buffer.alloc(32, 7).toString("base64");
    expect(checkProductionConfig({ ...g, JWT_SECRET: same, AI_KEY_ENCRYPTION_KEY: same }).errors.some((e) => /differ/.test(e))).toBe(true);
  });

  it("an empty environment lists every required setting at once", () => {
    expect(checkProductionConfig({}).errors.length).toBeGreaterThanOrEqual(5);
  });

  it("push and the browser-preview CORS setting only produce warnings", () => {
    const r = checkProductionConfig({ ...good(), FCM_SERVICE_ACCOUNT_FILE: undefined, PALMDECK_CORS_ORIGINS: "http://localhost:8082" });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toHaveLength(2);
  });
});

describe("open sign-up", () => {
  it("is only a warning, and closing it removes the warning", () => {
    const open = checkProductionConfig({ ...good(), PALMDECK_REGISTRATION: undefined });
    expect(open.errors).toEqual([]);
    expect(open.warnings.join(" ")).toMatch(/Sign-up is open/);
    expect(checkProductionConfig(good()).warnings.join(" ")).not.toMatch(/Sign-up is open/);
  });
});
