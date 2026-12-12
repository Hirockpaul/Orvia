import { describe, expect, it } from "vitest";
import { onlineFirst } from "../src/chat/order";

describe("PC picker order", () => {
  it("puts online PCs first, keeps the rest in order, and does not change the input", () => {
    const pcs = [{ id: "a", online: false }, { id: "b", online: true }, { id: "c", online: false }, { id: "d", online: true }];
    expect(onlineFirst(pcs).map((p) => p.id)).toEqual(["b", "d", "a", "c"]);
    expect(pcs.map((p) => p.id)).toEqual(["a", "b", "c", "d"]);
  });
});
