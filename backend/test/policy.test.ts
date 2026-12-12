import { describe, it, expect } from "vitest";
import { evaluateStep, evaluatePlan, MIN_LEVEL, type AccessLevel } from "../src/policy.js";
import { ACTION_NAMES, Step, type Step as StepT } from "../src/actions/schemas.js";

const samples: Record<string, unknown> = {
  "files.search": { action: "files.search", args: { name: "a" } },
  "files.send": { action: "files.send", args: { fileRef: "f_1" } },
  "files.print": { action: "files.print", args: { fileRef: "f_1" } },
  "files.delete": { action: "files.delete", args: { fileRefs: ["f_1"] } },
  "app.close": { action: "app.close", args: { processName: "chrome.exe" } },
  "system.lock": { action: "system.lock", args: {} },
  "system.shutdown": { action: "system.shutdown", args: {} },
  "watch.download": { action: "watch.download", args: {} },
};
const step = (name: string): StepT => Step.parse(samples[name]);
const pc = (accessLevel: AccessLevel, revoked = false) => ({ accessLevel, revoked });

describe("policy: table of action × access level", () => {
  // [action, basic, standard, full]
  const table: [string, string, string, string][] = [
    ["files.search", "allow", "allow", "allow"],
    ["files.send", "allow", "allow", "allow"],
    ["watch.download", "allow", "allow", "allow"],
    ["files.print", "deny", "ask", "ask"],
    ["files.delete", "deny", "ask", "ask"],
    ["app.close", "deny", "ask", "ask"],
    ["system.lock", "deny", "ask", "ask"],
    ["system.shutdown", "deny", "ask", "ask"],
  ];
  for (const [action, b, s, f] of table)
    it(action, () => {
      expect(evaluateStep(step(action), pc("basic")).decision).toBe(b);
      expect(evaluateStep(step(action), pc("standard")).decision).toBe(s);
      expect(evaluateStep(step(action), pc("full")).decision).toBe(f);
    });

  it("table covers every action", () => {
    expect(table.map((r) => r[0]).sort()).toEqual([...ACTION_NAMES].sort());
    expect(Object.keys(MIN_LEVEL).sort()).toEqual([...ACTION_NAMES].sort());
  });
});

describe("policy: rules", () => {
  it("revoked PC denies everything, even safe actions at full access", () => {
    for (const a of ACTION_NAMES) {
      const v = evaluateStep(step(a), pc("full", true));
      expect(v.decision).toBe("deny");
      expect(v.reason).toBe("pc_revoked");
    }
  });

  it("full access never auto-runs risky actions", () => {
    for (const a of ACTION_NAMES) {
      const v = evaluateStep(step(a), pc("full"));
      if (v.risk === "ask") expect(v.decision).toBe("ask");
    }
  });

  it("deny reason names the needed level", () => {
    expect(evaluateStep(step("files.delete"), pc("basic")).reason).toBe("requires_standard_access");
  });
});

describe("policy: plans", () => {
  const plan = (...names: string[]) => ({ steps: names.map(step) });

  it("allow when all safe", () => {
    expect(evaluatePlan(plan("files.search", "files.send"), pc("basic")).decision).toBe("allow");
  });
  it("ask when any step needs approval", () => {
    expect(evaluatePlan(plan("files.search", "files.delete"), pc("standard")).decision).toBe("ask");
  });
  it("deny wins over ask and allow (all-or-nothing)", () => {
    const v = evaluatePlan(plan("files.search", "files.delete", "system.shutdown"), pc("basic"));
    expect(v.decision).toBe("deny");
    expect(v.steps).toHaveLength(3);
  });
});
