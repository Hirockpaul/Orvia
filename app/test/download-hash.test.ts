import { describe, it, expect } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { sha256Hex } from "../src/api/sha256";
import { ApiClient, type TokenStore } from "../src/api/client";
import { describeError } from "../src/api/errors";
import type { Tokens } from "../src/api/types";

const node = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("sha256Hex matches Node's crypto", () => {
  it("known vectors", () => {
    expect(sha256Hex(new Uint8Array())).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("every length around the 64-byte block and padding edges, plus random sizes", () => {
    for (let n = 0; n <= 200; n++) { const b = randomBytes(n); expect(sha256Hex(b)).toBe(node(b)); }
    for (const n of [1000, 4095, 65_537, 1_000_003]) { const b = randomBytes(n); expect(sha256Hex(b)).toBe(node(b)); }
  });
});

class Mem implements TokenStore { t: Tokens | null = { token: "T", refreshToken: "R" }; async load() { return this.t; } async save(t: Tokens) { this.t = t; } async clear() { this.t = null; } }
const client = (body: Uint8Array, hash: string | null) => new ApiClient({
  baseUrl: "https://srv", store: new Mem(),
  fetchImpl: (async () => new Response(body as BodyInit, { status: 200, headers: hash === null ? {} : { "x-palmdeck-sha256": hash } })) as unknown as typeof fetch,
});

describe("downloadTransfer refuses a file that doesn't match the PC's hash", () => {
  const file = randomBytes(3000);
  it("matching hash: bytes come back unchanged", async () => {
    expect(Buffer.from(await client(file, node(file)).downloadTransfer("t1")).equals(file)).toBe(true);
  });
  it("one changed byte: refused with a plain message", async () => {
    const bad = Uint8Array.from(file); bad[1234] ^= 1;
    const err = await client(bad, node(file)).downloadTransfer("t1").catch((e) => e);
    expect(err).toMatchObject({ code: "bad_response", reason: "hash_mismatch" });
    expect(describeError(err)).toMatch(/damaged or changed/);
  });
  it("missing or malformed hash header: refused, never trusted blindly", async () => {
    await expect(client(file, null).downloadTransfer("t1")).rejects.toMatchObject({ reason: "hash_mismatch" });
    await expect(client(file, "zz").downloadTransfer("t1")).rejects.toMatchObject({ reason: "hash_mismatch" });
  });
});
