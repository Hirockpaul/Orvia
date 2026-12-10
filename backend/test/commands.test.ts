import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { newDevice, signWs, makeSchema, now, sig } from "./helpers.js";
import { uploadMessage } from "../src/deviceauth.js";
import { ConnectorRegistry } from "../src/connectors.js";

let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>, base: string;
const SECRET = "c".repeat(40);

beforeAll(async () => {
  ({ pool, drop } = await makeSchema("cmd"));
  app = buildApp({ pool, jwtSecret: SECRET, rateLimitMax: 1000, approvalSigningKey: "" }); // approvals are tested in approvals.test.ts
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `127.0.0.1:${(app.server.address() as { port: number }).port}`;
});
afterAll(async () => { await app.close(); await drop(); });

let n = 0;
async function user() {
  const creds = { email: `cmd${++n}@x.io`, password: "a-long-password-1" };
  const r = await app.inject({ method: "POST", url: "/auth/register", payload: creds });
  const l = await app.inject({ method: "POST", url: "/auth/login", payload: creds });
  return { id: r.json().id as string, token: l.json().token as string };
}
async function pc(userId: string, level: "basic" | "standard" | "full" = "basic") {
  const dev = newDevice();
  const id = (await pool.query(`INSERT INTO pcs(user_id,name,access_level,device_pubkey) VALUES($1,'pc',$2,$3) RETURNING id`, [userId, level, dev.publicKeyB64])).rows[0].id as string;
  return { id, dev };
}

/** A fake PC: connects with a real signature, records commands, and answers with `reply`. */
async function fakeConnector(p: { id: string; dev: ReturnType<typeof newDevice> }, reply?: (cmd: any, ws: WebSocket) => void | Promise<void>) {
  const s = signWs(p.dev.privateKey, p.id);
  const ws = new WebSocket(`ws://${base}/ws/connector?pcId=${p.id}`, { headers: { "x-palmdeck-ts": String(s.ts), "x-palmdeck-sig": s.sig } });
  const received: any[] = [];
  ws.on("message", async (d) => {
    const m = JSON.parse(d.toString());
    if (m.type !== "command") return;
    received.push(m);
    await reply?.(m, ws);
  });
  await new Promise<void>((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  for (let i = 0; i < 60 && !(await app.inject({ method: "GET", url: "/pcs", headers: {} })).statusCode; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 150)); // let the server finish registering the socket
  return { ws, received };
}
const answer = (ws: WebSocket, stepId: string, body: object) => ws.send(JSON.stringify({ type: "result", stepId, ...body }));
const cmd = (token: string, pcId: string, body: unknown) =>
  app.inject({ method: "POST", url: `/pcs/${pcId}/commands`, payload: body as object, headers: { authorization: `Bearer ${token}` } });

describe("commands: policy runs before anything reaches the PC", () => {
  it("dispatches a safe action and returns the PC's result", async () => {
    const u = await user(); const p = await pc(u.id);
    const c = await fakeConnector(p, (m, ws) => answer(ws, m.stepId, { ok: true, data: { items: [{ ref: "f_abc", name: "resume.pdf" }] } }));
    const res = await cmd(u.token, p.id, { action: "files.search", args: { name: "resume", ext: "pdf" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, data: { items: [{ ref: "f_abc" }] } });
    expect(c.received[0]).toMatchObject({ type: "command", action: "files.search", args: { name: "resume", ext: "pdf" } });
    c.ws.close();
  });

  it("accepts results with null fields (regression: the C# connector once sent error: null)", async () => {
    const u = await user(); const p = await pc(u.id);
    const c = await fakeConnector(p, (m, ws) => answer(ws, m.stepId, { ok: true, data: { items: [] }, error: null }));
    const res = await cmd(u.token, p.id, { action: "files.search", args: { name: "a" } });
    expect(res.json()).toMatchObject({ ok: true, data: { items: [] } });
    expect(c.ws.readyState).toBe(WebSocket.OPEN); // not kicked off for a "bad message"
    c.ws.close();
  });

  it("rejects unknown actions and extra args with 400, and nothing is sent", async () => {
    const u = await user(); const p = await pc(u.id);
    const c = await fakeConnector(p);
    expect((await cmd(u.token, p.id, { action: "terminal.execute", args: { command: "calc" } })).statusCode).toBe(400);
    expect((await cmd(u.token, p.id, { action: "files.search", args: { name: "a", path: "C:\\" } })).statusCode).toBe(400);
    expect((await cmd(u.token, p.id, { action: "files.search", args: { name: "..\\..\\Windows" } })).statusCode).toBe(400);
    expect(c.received).toHaveLength(0);
    c.ws.close();
  });

  it("denies risky actions at basic (403) and asks at standard (409); the PC never sees them", async () => {
    const u = await user(); const basic = await pc(u.id, "basic"); const std = await pc(u.id, "standard");
    const c1 = await fakeConnector(basic); const c2 = await fakeConnector(std);
    const body = { action: "files.delete", args: { fileRefs: ["f_1"] } };
    expect((await cmd(u.token, basic.id, body)).json()).toMatchObject({ error: "denied", reason: "requires_standard_access" });
    expect((await cmd(u.token, std.id, body)).json()).toEqual({ error: "approval_required" });
    expect(c1.received).toHaveLength(0);
    expect(c2.received).toHaveLength(0);
    c1.ws.close(); c2.ws.close();
  });

  it("offline PC → 409; someone else's PC → 404; no token → 401", async () => {
    const u = await user(), other = await user(); const p = await pc(u.id);
    const body = { action: "files.search", args: { name: "a" } };
    expect((await cmd(u.token, p.id, body)).json()).toEqual({ error: "pc_offline" });
    expect((await cmd(other.token, p.id, body)).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/pcs/${p.id}/commands`, payload: body })).statusCode).toBe(401);
  });

  it("revoked PC is denied even for safe actions", async () => {
    const u = await user(); const p = await pc(u.id);
    await pool.query("UPDATE pcs SET revoked_at=now() WHERE id=$1", [p.id]);
    expect((await cmd(u.token, p.id, { action: "files.search", args: { name: "a" } })).json()).toMatchObject({ reason: "pc_revoked" });
  });

  it("if the PC disconnects mid-command the caller gets pc_disconnected", async () => {
    const u = await user(); const p = await pc(u.id);
    const c = await fakeConnector(p, (_m, ws) => ws.close());
    const res = await cmd(u.token, p.id, { action: "files.search", args: { name: "a" } });
    expect(res.json()).toMatchObject({ ok: false, error: "pc_disconnected" });
    c.ws.close();
  });

  it("audits start and outcome", async () => {
    const u = await user(); const p = await pc(u.id);
    const c = await fakeConnector(p, (m, ws) => answer(ws, m.stepId, { ok: false, error: "not_found" }));
    await cmd(u.token, p.id, { action: "files.search", args: { name: "a" } });
    const ev = (await pool.query("SELECT event FROM audit_log WHERE pc_id=$1 AND event LIKE 'step.%' ORDER BY id", [p.id])).rows.map((r) => r.event);
    expect(ev).toEqual(["step.started", "step.failed"]);
    c.ws.close();
  });
});

describe("registry: results are bound to the PC that was asked", () => {
  it("another PC cannot answer someone else's command", async () => {
    const reg = new ConnectorRegistry();
    const fake = { send() {}, close() {} } as unknown as WebSocket;
    reg.add("pc-A", fake);
    const stepId = randomUUID();
    const p = reg.dispatch("pc-A", stepId, "files.search", {}, 5000);
    expect(reg.settle(stepId, "pc-B", { ok: true, data: { evil: 1 } })).toBe(false);
    expect(reg.settle(stepId, "pc-A", { ok: true })).toBe(true);
    expect(await p).toEqual({ ok: true });
    expect(reg.settle(stepId, "pc-A", { ok: true })).toBe(false); // cannot answer twice
  });

  it("times out", async () => {
    const reg = new ConnectorRegistry();
    reg.add("pc-A", { send() {}, close() {} } as unknown as WebSocket);
    expect(await reg.dispatch("pc-A", randomUUID(), "files.search", {}, 50)).toEqual({ ok: false, error: "timeout" });
  });
});

describe("transfers (file relay)", () => {
  const file = Buffer.from("%PDF-1.4 hello resume");
  const sha = createHash("sha256").update(file).digest("hex");
  const upload = (p: { id: string; dev: ReturnType<typeof newDevice> }, stepId: string, o: { body?: Buffer; sha?: string; signedSize?: number; ts?: number; contentType?: string; name?: string } = {}) => {
    const body = o.body ?? file, ts = o.ts ?? now(), hash = o.sha ?? sha;
    return app.inject({
      method: "POST", url: "/transfers", payload: body,
      headers: {
        "content-type": o.contentType ?? "application/octet-stream",
        "x-palmdeck-pc": p.id, "x-palmdeck-step": stepId, "x-palmdeck-ts": String(ts), "x-palmdeck-sha256": hash,
        "x-palmdeck-name": encodeURIComponent(o.name ?? "resume.pdf"),
        "x-palmdeck-sig": sig(p.dev.privateKey, uploadMessage(p.id, ts, stepId, hash, o.signedSize ?? body.length)),
      },
    });
  };
  const dl = (token: string, id: string) => app.inject({ method: "GET", url: `/transfers/${id}`, headers: { authorization: `Bearer ${token}` } });

  it("full flow: command → PC uploads → phone downloads identical bytes; others get 404", async () => {
    const u = await user(), other = await user(); const p = await pc(u.id);
    let transferId = "";
    const c = await fakeConnector(p, async (m, ws) => {
      const up = await upload(p, m.stepId, { name: "my résumé.pdf" });
      transferId = up.json().transferId;
      answer(ws, m.stepId, { ok: true, data: { transferId, name: "my résumé.pdf", size: file.length } });
    });
    const res = await cmd(u.token, p.id, { action: "files.send", args: { fileRef: "f_abc123" } });
    expect(res.json()).toMatchObject({ ok: true, data: { transferId } });

    const got = await dl(u.token, transferId);
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload.equals(file)).toBe(true);
    expect(got.headers["content-type"]).toBe("application/octet-stream");
    expect(got.headers["x-content-type-options"]).toBe("nosniff");
    expect(got.headers["content-disposition"]).toContain("attachment");
    expect((await dl(other.token, transferId)).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/transfers/${transferId}` })).statusCode).toBe(401);
    c.ws.close();
  });

  it("a PC cannot upload unless a files.send command is waiting for it", async () => {
    const u = await user(); const p = await pc(u.id);
    expect((await upload(p, randomUUID())).statusCode).toBe(409);
  });

  it("rejects bad signature, other PC's key, stale ts, size/hash mismatch, wrong content-type", async () => {
    const u = await user(); const p = await pc(u.id); const stranger = await pc(u.id);
    const results: Record<string, number> = {};
    const c = await fakeConnector(p, async (m, ws) => {
      results.otherKey = (await upload({ id: p.id, dev: stranger.dev }, m.stepId)).statusCode;
      results.stale = (await upload(p, m.stepId, { ts: now() - 3600 })).statusCode;
      results.sizeLie = (await upload(p, m.stepId, { signedSize: 5 })).statusCode;
      results.hashLie = (await upload(p, m.stepId, { sha: "a".repeat(64) })).statusCode;
      results.json = (await upload(p, m.stepId, { contentType: "application/json" })).statusCode;
      results.ok = (await upload(p, m.stepId)).statusCode;
      results.twice = (await upload(p, m.stepId)).statusCode;
      answer(ws, m.stepId, { ok: true });
    });
    await cmd(u.token, p.id, { action: "files.send", args: { fileRef: "f_x" } });
    expect(results).toMatchObject({ otherKey: 401, stale: 401, sizeLie: 401, hashLie: 400, json: 400, ok: 201 });
    expect(results.twice).toBe(409);
    c.ws.close();
  });

  it("expired transfers cannot be downloaded", async () => {
    const u = await user(); const p = await pc(u.id);
    let id = "";
    const c = await fakeConnector(p, async (m, ws) => { id = (await upload(p, m.stepId)).json().transferId; answer(ws, m.stepId, { ok: true }); });
    await cmd(u.token, p.id, { action: "files.send", args: { fileRef: "f_x" } });
    await pool.query("UPDATE transfers SET expires_at = now() - interval '1 second' WHERE id=$1", [id]);
    expect((await dl(u.token, id)).statusCode).toBe(404);
    c.ws.close();
  });

  it("enforces the size limit", async () => {
    const u = await user(); const p = await pc(u.id);
    let status = 0;
    const big = Buffer.alloc(26 * 1024 * 1024, 1);
    const c = await fakeConnector(p, async (m, ws) => {
      status = (await upload(p, m.stepId, { body: big, sha: createHash("sha256").update(big).digest("hex") })).statusCode;
      answer(ws, m.stepId, { ok: false, error: "too_large" });
    });
    await cmd(u.token, p.id, { action: "files.send", args: { fileRef: "f_x" } });
    expect(status).toBe(413);
    c.ws.close();
  });
});
