import { describe, expect, it } from "vitest";
import { addShortcut, hasShortcut, MAX_LENGTH, MAX_SHORTCUTS, parseShortcuts, removeShortcut } from "../src/chat/shortcuts";

describe("saved commands", () => {
  it("adds newest first, trims, collapses spaces, ignores empty text", () => {
    const l = addShortcut(addShortcut([], "lock my pc"), "  print   my resume ");
    expect(l).toEqual(["print my resume", "lock my pc"]);
    expect(addShortcut(l, "   ")).toEqual(l);
  });
  it("saving the same command again moves it to the front instead of repeating it", () => {
    expect(addShortcut(["b", "Lock my PC"], "lock my pc")).toEqual(["lock my pc", "b"]);
    expect(hasShortcut(["Lock my PC"], " lock  my pc ")).toBe(true);
  });
  it("removes regardless of letter case", () => expect(removeShortcut(["Lock", "b"], "lock")).toEqual(["b"]));
  it("keeps at most the limit, dropping the oldest, and cuts very long text", () => {
    let l: string[] = [];
    for (let i = 0; i < MAX_SHORTCUTS + 3; i++) l = addShortcut(l, `cmd ${i}`);
    expect(l).toHaveLength(MAX_SHORTCUTS);
    expect(l[0]).toBe(`cmd ${MAX_SHORTCUTS + 2}`);
    expect(addShortcut([], "x".repeat(999))[0]).toHaveLength(MAX_LENGTH);
  });
  it("stays small enough for secure storage even with wide characters", () => {
    let l: string[] = [];
    for (let i = 0; i < MAX_SHORTCUTS; i++) l = addShortcut(l, `${i} ` + "अ".repeat(190));
    expect(new TextEncoder().encode(JSON.stringify(l)).length).toBeLessThanOrEqual(1800);
    expect(l.length).toBeGreaterThanOrEqual(1);
  });
  it("reads back what was stored, keeping the order, and treats junk as empty", () => {
    expect(parseShortcuts(JSON.stringify(["a", "b"]))).toEqual(["a", "b"]);
    for (const junk of [null, "", "not json", "{}", "5", JSON.stringify([1, null])]) expect(parseShortcuts(junk)).toEqual([]);
  });
});
