import { describe, it, expect } from "vitest";
import { activeTasks, ago, isActive, parseTasks, statusTone, tapRoute } from "../src/history/model";

const ID = "11111111-1111-4111-8111-111111111111";
const PC = "22222222-2222-4222-8222-222222222222";
const row = (o: Record<string, unknown> = {}) => ({ id: ID, pc_id: PC, goal: "lock my pc", status: "done", created_at: "2030-01-01T00:00:00.000Z", ...o });

describe("parseTasks", () => {
  it("keeps good rows and drops malformed ones", () => {
    expect(parseTasks([row()])).toHaveLength(1);
    for (const bad of [null, 3, row({ id: "x" }), row({ pc_id: null }), row({ goal: 5 }), row({ status: "hacked" }), row({ created_at: "never" })]) expect(parseTasks([bad])).toEqual([]);
    expect(parseTasks("nope")).toEqual([]);
  });
  it("keeps only a plain action name as the first action", () => {
    expect(parseTasks([row({ first_action: "files.search" })])[0]!.firstAction).toBe("files.search");
    for (const bad of [undefined, null, 5, "rm -rf /", "<b>x</b>", "a".repeat(80)]) expect(parseTasks([row({ first_action: bad })])[0]!.firstAction).toBeNull();
  });
  it("caps long goals", () => { expect(parseTasks([row({ goal: "g".repeat(900) })])[0]!.goal).toHaveLength(200); });
});

describe("what counts as running (this decides whether the Stop bar shows)", () => {
  it("running and waiting-for-approval are active; everything else is not", () => {
    const by = (status: string) => isActive({ status } as never);
    expect(by("running")).toBe(true); expect(by("awaiting_approval")).toBe(true);
    for (const s of ["planned", "done", "failed", "cancelled"]) expect(by(s)).toBe(false);
  });
  it("activeTasks filters a list", () => {
    const l = parseTasks([row({ status: "running" }), row({ status: "done" }), row({ status: "awaiting_approval" })]);
    expect(activeTasks(l).map((t) => t.status)).toEqual(["running", "awaiting_approval"]);
  });
});

describe("display helpers", () => {
  it("ago", () => { const n = 10_000_000; expect(ago(n - 5_000, n)).toBe("just now"); expect(ago(n - 5 * 60_000, n)).toBe("5 min ago"); expect(ago(n - 3 * 3_600_000, n)).toBe("3 h ago"); expect(ago(n - 2 * 86_400_000, n)).toBe("2 d ago"); expect(ago(n + 9999, n)).toBe("just now"); });
  it("status tone", () => { expect(statusTone("done")).toBe("ok"); expect(statusTone("failed")).toBe("bad"); expect(statusTone("running")).toBe("warn"); expect(statusTone("cancelled")).toBe("dim"); });
});

describe("tapRoute (notification data is untrusted)", () => {
  it("approval -> approvals with a valid id", () => { expect(tapRoute({ type: "approval", approvalId: ID })).toEqual({ screen: "approvals", approvalId: ID }); });
  it("download events -> history", () => { expect(tapRoute({ type: "download_finished", pcId: PC })).toEqual({ screen: "history" }); expect(tapRoute({ type: "watch_timeout" })).toEqual({ screen: "history" }); });
  it("everything else is ignored", () => {
    for (const d of [null, "x", {}, { type: "approval" }, { type: "approval", approvalId: "../x" }, { type: "open_url", url: "http://evil" }, { type: ["approval"] }]) expect(tapRoute(d)).toBeNull();
  });
});
