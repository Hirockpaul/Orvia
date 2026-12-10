import { describe, it, expect } from "vitest";
import { normalizeServerUrl as n } from "../src/api/server-url";

describe("server address rules (the phone sends passwords there)", () => {
  it.each([
    ["https://api.palmdeck.app", "https://api.palmdeck.app"], ["api.palmdeck.app", "https://api.palmdeck.app"], ["  https://api.palmdeck.app/  ", "https://api.palmdeck.app"],
    ["https://x.example.com:8443", "https://x.example.com:8443"], ["HTTPS://API.PALMDECK.APP", "https://api.palmdeck.app"],
  ])("accepts %s", (raw, out) => expect(n(raw)).toBe(out));

  it.each([["http://10.0.2.2:3100", "http://10.0.2.2:3100"], ["http://localhost:3100", "http://localhost:3100"], ["http://192.168.1.20:3100", "http://192.168.1.20:3100"],
    ["http://my-pc.local:3100", "http://my-pc.local:3100"], ["http://172.20.1.1", "http://172.20.1.1"]])("allows plain http for a development machine: %s", (raw, out) =>
    expect(n(raw)).toBe(out));

  it.each([
    "http://api.palmdeck.app", "http://8.8.8.8", "http://172.32.0.1", "http://evil.com/?x=1", "ftp://x.com", "javascript:alert(1)", "https://user:pw@x.com",
    "https://x.com/path", "https://x.com?q=1", "https://x.com#f", "", "   ", "not a url!!", "https://" + "a".repeat(250) + ".com", "http://localhost.evil.com",
  ])("rejects %j", (raw) => expect(n(raw)).toBeNull());
});
