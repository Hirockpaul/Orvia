import { describe, it, expect } from "vitest";
import { Step, Plan, ACTION_NAMES } from "../src/actions/schemas.js";
import { RISK } from "../src/actions/risk.js";

const ok = (x: unknown) => Step.safeParse(x).success;

describe("action schemas", () => {
  it("accepts valid steps", () => {
    expect(ok({ action: "files.search", args: { name: "resume", ext: "pdf", modifiedWithinDays: 7 } })).toBe(true);
    expect(ok({ action: "files.send", args: { fileRef: "f_91" } })).toBe(true);
    expect(ok({ action: "system.lock", args: {} })).toBe(true);
  });

  it("applies defaults", () => {
    const r = Step.parse({ action: "system.shutdown", args: {} });
    expect(r.action === "system.shutdown" && r.args.delaySeconds).toBe(60);
  });

  it("rejects unknown actions, including shell-like ones", () => {
    for (const a of ["terminal.execute", "shell.run", "files.read_passwords", "FILES.SEARCH", ""])
      expect(ok({ action: a, args: {} })).toBe(false);
  });

  it("rejects extra args (no smuggled fields)", () => {
    expect(ok({ action: "system.lock", args: { cmd: "rm -rf /" } })).toBe(false);
    expect(ok({ action: "files.send", args: { fileRef: "f_1", path: "C:\\x" } })).toBe(false);
    expect(ok({ action: "files.send", args: { fileRef: "f_1" }, extra: 1 })).toBe(false);
  });

  it("rejects path traversal and raw paths", () => {
    expect(ok({ action: "files.search", args: { name: "..\\..\\Windows" } })).toBe(false);
    expect(ok({ action: "files.search", args: { name: "../etc/passwd" } })).toBe(false);
    expect(ok({ action: "files.send", args: { fileRef: "C:\\Users\\me\\secret.pdf" } })).toBe(false);
    expect(ok({ action: "files.send", args: { fileRef: "../../x" } })).toBe(false);
  });

  it("rejects out-of-range and wrong-type values", () => {
    expect(ok({ action: "files.search", args: { name: "a", modifiedWithinDays: 0 } })).toBe(false);
    expect(ok({ action: "files.search", args: { name: "a", modifiedWithinDays: 9999 } })).toBe(false);
    expect(ok({ action: "files.search", args: { name: "a", modifiedWithinDays: "7" } })).toBe(false);
    expect(ok({ action: "system.shutdown", args: { delaySeconds: -1 } })).toBe(false);
    expect(ok({ action: "files.delete", args: { fileRefs: [] } })).toBe(false);
    expect(ok({ action: "files.delete", args: { fileRefs: Array(201).fill("f_1") } })).toBe(false);
    expect(ok({ action: "app.close", args: { processName: "chrome.exe; calc" } })).toBe(false);
  });

  it("plan needs 1..10 valid steps", () => {
    const s = { action: "system.lock", args: {} };
    expect(Plan.safeParse({ steps: [] }).success).toBe(false);
    expect(Plan.safeParse({ steps: Array(11).fill(s) }).success).toBe(false);
    expect(Plan.safeParse({ steps: [s, { action: "nope", args: {} }] }).success).toBe(false);
    expect(Plan.safeParse({ steps: [s] }).success).toBe(true);
  });

  it("every action has a risk level, and none is missing or extra", () => {
    expect(Object.keys(RISK).sort()).toEqual([...ACTION_NAMES].sort());
    expect(ACTION_NAMES).toHaveLength(7);
  });

  it("destructive actions are never 'safe'", () => {
    for (const a of ["files.delete", "app.close", "system.lock", "system.shutdown"] as const)
      expect(RISK[a]).not.toBe("safe");
  });
});
