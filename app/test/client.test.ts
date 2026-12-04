import { describe, it, expect } from "vitest";
import { ApiClient, ApiError, type TokenStore } from "../src/api/client";
import { describeError } from "../src/api/errors";
import type { Tokens } from "../src/api/types";

class MemStore implements TokenStore {
  t: Tokens | null = null; saves = 0;
  async load() { return this.t; }
  async save(t: Tokens) { this.t = t; this.saves++; }
  async clear() { this.t = null; }
}
interface Call { path: string; method: string; auth?: string; body?: unknown }
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });

/** A tiny fake server: "valid" access tokens are tracked, refresh tokens work once. */
function fake() {
  const calls: Call[] = [];
  const s = { access: new Set(["A1"]), refresh: new Map([["R1", "ok"]]), n: 1, refreshCalls: 0, down: false };
  const f = (async (url: string, init: RequestInit) => {
    if (s.down) throw new TypeError("fetch failed");
    const path = url.replace("https://srv", "");
    const auth = (init.headers as Record<string, string>).authorization?.replace("Bearer ", "");
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ path, method: init.method!, auth, body });
    if (path === "/auth/login") return body.password === "right-password" ? json({ token: "A1", refreshToken: "R1" }) : json({ error: "x" }, 401);
    if (path === "/auth/register") return body.email === "taken@x.io" ? json({}, 409) : json({ id: "u" }, 201);
    if (path === "/auth/refresh") {
      s.refreshCalls++;
      if (!s.refresh.delete(body.refreshToken)) return json({ error: "x" }, 401);
      s.n++; s.access.add(`A${s.n}`); s.refresh.set(`R${s.n}`, "ok");
      return json({ token: `A${s.n}`, refreshToken: `R${s.n}` });
    }
    if (path === "/auth/logout") return new Response(null, { status: 204 });
    if (!auth || !s.access.has(auth)) return json({ error: "Unauthorized" }, 401);
    if (path === "/pcs") return json({ items: [{ id: "p1", name: "Home", access_level: "basic", last_seen: null, revoked_at: null, online: true }] });
    if (path === "/approvals") return json({ items: [{ id: "11111111-1111-4111-8111-111111111111", pc_id: "22222222-2222-4222-8222-222222222222", action: "system.lock", card: "Lock the PC", expires_at: "2030-01-01T00:00:00Z" }, { id: "bad" }] });
    if (path === "/tasks") return json({ items: [{ id: "33333333-3333-4333-8333-333333333333", pc_id: "22222222-2222-4222-8222-222222222222", goal: "lock my pc", status: "running", created_at: "2030-01-01T00:00:00Z" }, { id: "x", status: "weird" }] });
    if (path === "/push/devices") return new Response(null, { status: 204 });
    if (path === "/boom") return json({ error: "secret server text" }, 500);
    if (path === "/html") return new Response("<html>", { status: 200 });
    return json({}, 404);
  }) as unknown as typeof fetch;
  return { s, calls, f };
}
const mk = (extra: Partial<ConstructorParameters<typeof ApiClient>[0]> = {}) => {
  const fk = fake(), store = new MemStore(); let signedOut = 0;
  const c = new ApiClient({ baseUrl: "https://srv", store, fetchImpl: fk.f, onSignedOut: () => signedOut++, ...extra });
  return { c, store, fk, out: () => signedOut };
};

describe("login / register", () => {
  it("login stores the session; later calls carry the access token", async () => {
    const { c, store, fk } = mk();
    await c.login("a@x.io", "right-password");
    expect(store.t).toEqual({ token: "A1", refreshToken: "R1" });
    expect((await c.listPcs())[0]!.name).toBe("Home");
    expect(fk.calls.at(-1)!.auth).toBe("A1");
  });
  it("wrong password: 'unauthorized', nothing stored", async () => {
    const { c, store } = mk();
    await expect(c.login("a@x.io", "wrong")).rejects.toMatchObject({ code: "unauthorized" });
    expect(store.t).toBeNull();
    expect(await c.hasSession()).toBe(false);
  });
  it("register maps a taken email to 'conflict'", async () => {
    await expect(mk().c.register("taken@x.io", "right-password")).rejects.toMatchObject({ code: "conflict" });
    await expect(mk().c.register("new@x.io", "right-password")).resolves.toBeUndefined();
  });
  it("a server that returns junk instead of tokens is rejected", async () => {
    const store = new MemStore();
    const c = new ApiClient({ baseUrl: "https://srv", store, fetchImpl: (async () => json({ token: 5 })) as unknown as typeof fetch });
    await expect(c.login("a@x.io", "x")).rejects.toMatchObject({ code: "bad_response" });
    expect(store.t).toBeNull();
  });
});

describe("session handling", () => {
  it("a restart picks the saved session up from the store", async () => {
    const { c, store } = mk(); store.t = { token: "A1", refreshToken: "R1" };
    expect(await c.hasSession()).toBe(true);
    expect(await c.listPcs()).toHaveLength(1);
  });
  it("an expired access token is refreshed once and the call is retried transparently", async () => {
    const { c, store, fk } = mk(); store.t = { token: "OLD", refreshToken: "R1" };
    expect(await c.listPcs()).toHaveLength(1);
    expect(fk.s.refreshCalls).toBe(1);
    expect(store.t).toEqual({ token: "A2", refreshToken: "R2" });          // rotated and saved
    expect(fk.calls.filter((x) => x.path === "/pcs").map((x) => x.auth)).toEqual(["OLD", "A2"]);
  });
  it("many simultaneous 401s share ONE refresh (the single-use refresh token must not be spent twice)", async () => {
    const { c, store, fk, out } = mk(); store.t = { token: "OLD", refreshToken: "R1" };
    const r = await Promise.all([c.listPcs(), c.listPcs(), c.listPcs(), c.listPcs()]);
    expect(r.every((x) => x.length === 1)).toBe(true);
    expect(fk.s.refreshCalls).toBe(1);
    expect(out()).toBe(0);
  });
  it("a dead refresh token ends the session: store cleared, login screen triggered, 'signed_out'", async () => {
    const { c, store, out } = mk(); store.t = { token: "OLD", refreshToken: "STOLEN-AND-USED" };
    await expect(c.listPcs()).rejects.toMatchObject({ code: "signed_out" });
    expect(store.t).toBeNull();
    expect(out()).toBe(1);
    await expect(c.listPcs()).rejects.toMatchObject({ code: "signed_out" });   // no session now: no request is even attempted
  });
  it("no session at all: signed_out without touching the network", async () => {
    const { c, fk } = mk();
    await expect(c.listPcs()).rejects.toMatchObject({ code: "signed_out" });
    expect(fk.calls).toHaveLength(0);
  });
  it("a server outage during refresh does NOT log the user out", async () => {
    const store = new MemStore(); store.t = { token: "OLD", refreshToken: "R1" }; let out = 0;
    const f = (async (url: string) => (url.endsWith("/auth/refresh") ? json({}, 503) : json({}, 401))) as unknown as typeof fetch;
    const c = new ApiClient({ baseUrl: "https://srv", store, fetchImpl: f, onSignedOut: () => out++ });
    await expect(c.listPcs()).rejects.toMatchObject({ code: "server" });
    expect(store.t).not.toBeNull(); expect(out).toBe(0);
  });
  it("logout clears locally FIRST, even if the server is unreachable", async () => {
    const { c, store, fk } = mk(); await c.login("a@x.io", "right-password");
    fk.s.down = true;
    await expect(c.logout()).resolves.toBeUndefined();
    expect(store.t).toBeNull();
    fk.s.down = false;
    await c.login("a@x.io", "right-password");
    await c.logout();
    expect(fk.calls.at(-1)).toMatchObject({ path: "/auth/logout", body: { refreshToken: "R1" } });
  });
});

describe("errors", () => {
  it("maps network failure, server errors and junk bodies to stable codes; server text never leaks", async () => {
    const { c, fk, store } = mk(); store.t = { token: "A1", refreshToken: "R1" };
    await expect(c.request("GET", "/boom")).rejects.toMatchObject({ code: "server", status: 500 });
    await expect(c.request("GET", "/html")).rejects.toMatchObject({ code: "bad_response" });
    await expect(c.request("GET", "/nope")).rejects.toMatchObject({ code: "not_found" });
    fk.s.down = true;
    const e = await c.listPcs().catch((x) => x);
    expect(e).toBeInstanceOf(ApiError); expect(e.code).toBe("network");
    for (const code of ["network", "unauthorized", "signed_out", "bad_request", "not_found", "conflict", "rate_limited", "server", "bad_response"] as const)
      expect(describeError(new ApiError(code))).not.toMatch(/secret|token|key=/i);
    expect(describeError(new Error("sk-LEAK"))).toBe("Something went wrong. Try again.");
  });
  it("never follows redirects and times out requests", async () => {
    const seen: RequestInit[] = [];
    const store = new MemStore(); store.t = { token: "A1", refreshToken: "R1" };
    const c = new ApiClient({ baseUrl: "https://srv", store, fetchImpl: (async (_u: string, i: RequestInit) => { seen.push(i); return json({ items: [] }); }) as unknown as typeof fetch });
    await c.listPcs();
    expect(seen[0]!.redirect).toBe("error");
    expect(seen[0]!.signal).toBeDefined();
  });
  it("encodes ids in paths", async () => {
    const { c, fk, store } = mk(); store.t = { token: "A1", refreshToken: "R1" };
    await c.revokePc("../admin").catch(() => undefined);
    expect(fk.calls.at(-1)!.path).toBe("/pcs/..%2Fadmin/revoke");
  });
});

describe("approvals and push calls", () => {
  it("listApprovals returns only well-formed items", async () => {
    const f = fake(); const store = new MemStore(); store.t = { token: "A1", refreshToken: "R1" };
    const api = new ApiClient({ baseUrl: "https://srv", store, fetchImpl: f.f });
    const list = await api.listApprovals();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ action: "system.lock", card: "Lock the PC" });
  });
  it("registers and removes a push token with a JSON body", async () => {
    const f = fake(); const store = new MemStore(); store.t = { token: "A1", refreshToken: "R1" };
    const api = new ApiClient({ baseUrl: "https://srv", store, fetchImpl: f.f });
    await api.registerPush("t".repeat(30)); await api.unregisterPush("t".repeat(30));
    expect(f.calls.filter((c) => c.path === "/push/devices").map((c) => [c.method, (c.body as { token: string }).token.length])).toEqual([["POST", 30], ["DELETE", 30]]);
  });
});

describe("task list", () => {
  it("listTasks returns only well-formed rows", async () => {
    const f = fake(); const store = new MemStore(); store.t = { token: "A1", refreshToken: "R1" };
    const api = new ApiClient({ baseUrl: "https://srv", store, fetchImpl: f.f });
    expect(await api.listTasks()).toMatchObject([{ goal: "lock my pc", status: "running" }]);
  });
});

describe("default fetch (browser web build)", () => {
  // Found while recording the demo: browsers throw "Illegal invocation" if fetch is called as a method of another object
  // (`this.f(...)`), so the web build could never sign in. React Native does not care, which hid it.
  it("calls the global fetch with its own `this`, not the client", async () => {
    const real = globalThis.fetch;
    let sawThis: unknown = "unset";
    globalThis.fetch = function (this: unknown) { sawThis = this; return Promise.resolve(json({ token: "A1", refreshToken: "R1" })); } as typeof fetch;
    try {
      await new ApiClient({ baseUrl: "https://srv", store: new MemStore() }).login("a@b.co", "right-password");
      expect(sawThis === undefined || sawThis === globalThis).toBe(true);
    } finally { globalThis.fetch = real; }
  });
});
