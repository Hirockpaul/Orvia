import { describe, it, expect } from "vitest";
import { parsePairing as p } from "../src/pairing/parse";
import { waitForNewPc } from "../src/pairing/wait";
import type { Pc } from "../src/api/types";

const SERVER = "https://api.orvia.app";
// Exactly what connector/PairingLinkTests asserts the PC builds:
const FROM_PC = "orvia://pair?code=ABCD2345&server=https%3A%2F%2Fapi.orvia.app";

describe("parsePairing: what the camera / keyboard gives us", () => {
  it("accepts the link the PC builds", () => expect(p(FROM_PC, SERVER)).toEqual({ ok: true, code: "ABCD2345", server: "https://api.orvia.app" }));
  it("accepts a link without a server, and typed codes in any case / with dashes and spaces", () => {
    expect(p("orvia://pair?code=ABCD2345", SERVER)).toMatchObject({ ok: true, code: "ABCD2345", server: null });
    for (const typed of ["abcd2345", "ABCD-2345", " abcd 2345 ", "abcd-2345\n"]) expect(p(typed, SERVER)).toMatchObject({ ok: true, code: "ABCD2345" });
  });
  it("the server in the link must be the one the phone is signed in to", () => {
    expect(p("orvia://pair?code=ABCD2345&server=https%3A%2F%2Fevil.example", SERVER)).toEqual({ ok: false, reason: "wrong_server" });
    expect(p("orvia://pair?code=ABCD2345&server=not-a-url", SERVER)).toEqual({ ok: false, reason: "wrong_server" });
    expect(p("orvia://pair?code=ABCD2345&server=https%3A%2F%2Fapi.orvia.app", "https://api.orvia.app:8443")).toEqual({ ok: false, reason: "wrong_server" });
    expect(p("orvia://pair?code=ABCD2345&server=http%3A%2F%2F10.0.2.2%3A3100", "http://10.0.2.2:3100")).toMatchObject({ ok: true });
  });

  it.each([
    "https://evil.example/pair?code=ABCD2345", "http://orvia/pair?code=ABCD2345", "javascript:alert(1)", "tel:+100", "orvia://other?code=ABCD2345",
    "orvia://pair/extra?code=ABCD2345", "orvia://pair?code=ABCD2345&admin=1", "orvia://pair?code=ABCD2345&code=WXYZ2345", "orvia://pair?code=ABCD2345&server=a&server=b",
    "orvia://user:pw@pair?code=ABCD2345", "orvia://pair?code=ABCD2345#frag", "orvia://pair?code=ABCD2345&x=" + "a".repeat(400), "WIFI:S:net;P:pass;;",
  ])("refuses a QR that is not ours: %s", (t) => expect(p(t, SERVER)).toMatchObject({ ok: false, reason: "not_orvia" }));

  it.each([
    "", "   ", "ABC", "ABCD234", "ABCD23456", "ABCD234O", "ABCD234I", "ABCD2341", "ABCD2340", "ABCD 23-45 67", "../../etc", "ABCD2345; DROP",
    "orvia://pair?code=", "orvia://pair?code=ABCD", "orvia://pair?code=ABCD234%00", "orvia://pair",
  ])("refuses an invalid code: %j", (t) => expect(p(t, SERVER).ok).toBe(false));

  it("reports an empty input separately", () => expect(p("  ", SERVER)).toEqual({ ok: false, reason: "empty" }));
});

const pc = (id: string, extra: Partial<Pc> = {}): Pc => ({ id, name: id, access_level: "basic", last_seen: null, revoked_at: null, online: false, ...extra });

describe("waitForNewPc: waiting for the owner to press Allow", () => {
  const clock = () => { let t = 0; return { now: () => t, sleep: async (ms: number) => { t += ms; } }; };

  it("returns the new PC as soon as it appears", async () => {
    let n = 0; const c = clock();
    const r = await waitForNewPc(async () => (++n < 3 ? [pc("old")] : [pc("old"), pc("new")]), new Set(["old"]), c);
    expect(r).toMatchObject({ id: "new" }); expect(n).toBe(3);
  });
  it("ignores PCs it already knew and revoked ones", async () => {
    const c = clock();
    expect(await waitForNewPc(async () => [pc("old"), pc("gone", { revoked_at: "x" })], new Set(["old"]), { ...c, timeoutMs: 6000 })).toBe("timeout");
  });
  it("times out", async () => {
    const c = clock(); let calls = 0;
    expect(await waitForNewPc(async () => { calls++; return []; }, new Set(), { ...c, intervalMs: 2000, timeoutMs: 10_000 })).toBe("timeout");
    expect(calls).toBe(5);
  });
  it("a brief network failure is retried, not fatal", async () => {
    let n = 0; const c = clock();
    const r = await waitForNewPc(async () => { if (++n < 3) throw Object.assign(new Error("x"), { code: "network" }); return [pc("new")]; }, new Set(), c);
    expect(r).toMatchObject({ id: "new" });
  });
  it("a signed-out session stops the wait with the error", async () => {
    await expect(waitForNewPc(async () => { throw Object.assign(new Error("x"), { code: "signed_out" }); }, new Set(), clock())).rejects.toMatchObject({ code: "signed_out" });
  });
  it("can be cancelled, even between polls", async () => {
    const ac = new AbortController(); const c = clock(); let n = 0;
    const r = await waitForNewPc(async () => { if (++n === 2) ac.abort(); return []; }, new Set(), { ...c, signal: ac.signal });
    expect(r).toBe("cancelled"); expect(n).toBe(2);
    expect(await waitForNewPc(async () => [], new Set(), { ...c, signal: ac.signal })).toBe("cancelled");
  });
});
