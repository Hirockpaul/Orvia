import { describe, it, expect } from "vitest";
import { parseRegistration } from "../src/api/registration";

describe("parseRegistration", () => {
  it("reads open and closed", () => {
    expect(parseRegistration({ status: "ok", registration: "closed" })).toBe("closed");
    expect(parseRegistration({ status: "ok", registration: "open" })).toBe("open");
  });
  it("treats anything else as unknown, so the button stays visible", () => {
    for (const v of [null, undefined, 5, "closed", {}, { registration: "maybe" }, { registration: true }]) expect(parseRegistration(v)).toBe("unknown");
  });
});
