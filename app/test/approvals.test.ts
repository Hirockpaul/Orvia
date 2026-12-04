import { describe, it, expect } from "vitest";
import { active, decideError, isExpired, needsExtraConfirm, parseApprovals, tapTarget, timeLeft } from "../src/approvals/model";

const ID = "11111111-1111-4111-8111-111111111111";
const PC = "22222222-2222-4222-8222-222222222222";
const row = (o: Record<string, unknown> = {}) => ({ id: ID, pc_id: PC, action: "system.lock", card: "Lock the PC", expires_at: "2030-01-01T00:00:00.000Z", ...o });

describe("parseApprovals", () => {
  it("keeps a good row", () => {
    expect(parseApprovals([row()])).toEqual([{ id: ID, pcId: PC, action: "system.lock", card: "Lock the PC", expiresAt: Date.parse("2030-01-01T00:00:00.000Z") }]);
  });
  it("drops malformed rows instead of showing them", () => {
    const bad = [null, "x", 5, row({ id: "nope" }), row({ pc_id: 7 }), row({ card: 1 }), row({ action: null }), row({ expires_at: "soon" }), row({ expires_at: undefined })];
    expect(parseApprovals(bad)).toEqual([]);
    expect(parseApprovals({ not: "a list" })).toEqual([]);
    expect(parseApprovals(undefined)).toEqual([]);
  });
  it("caps very long card text", () => { expect(parseApprovals([row({ card: "x".repeat(5000) })])[0]!.card).toHaveLength(300); });
});

describe("expiry", () => {
  const a = parseApprovals([row({ expires_at: new Date(1_000_000 + 90_000).toISOString() })])[0]!;
  it("tells time left", () => { expect(timeLeft(a, 1_000_000)).toBe("1 min left"); expect(timeLeft(a, 1_000_000 + 50_000)).toBe("40 s left"); expect(timeLeft(a, 9e9)).toBe("0 s left"); });
  it("hides expired ones", () => { expect(isExpired(a, 1_000_000)).toBe(false); expect(isExpired(a, 1_090_000)).toBe(true); expect(active([a], 1_090_001)).toEqual([]); expect(active([a], 1_000_000)).toHaveLength(1); });
});

describe("tapTarget (notification data is untrusted)", () => {
  it("accepts a real approval notification", () => { expect(tapTarget({ type: "approval", approvalId: ID, pcId: PC })).toEqual({ approvalId: ID }); });
  it("rejects everything else", () => {
    for (const d of [null, undefined, "x", {}, { type: "approval" }, { type: "approval", approvalId: "../../etc" }, { type: "approval", approvalId: ID + "x" },
      { type: "download_finished", approvalId: ID }, { type: "approval", approvalId: { id: ID } }, { type: "approval", approvalId: `${ID}\n` }]) expect(tapTarget(d)).toBeNull();
  });
});

describe("misc", () => {
  it("extra confirm only for hard-to-undo actions", () => { expect(needsExtraConfirm("system.shutdown")).toBe(true); expect(needsExtraConfirm("files.delete")).toBe(true); expect(needsExtraConfirm("system.lock")).toBe(false); });
  it("decide errors are plain language", () => { expect(decideError("conflict", "x")).toContain("already ended"); expect(decideError("weird", "fallback")).toBe("fallback"); expect(decideError(undefined, "fallback")).toBe("fallback"); });
});
