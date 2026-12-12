import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import { createPublicKey } from "node:crypto";
import type pg from "pg";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { newDevice, signWs, makeSchema } from "./helpers.js";
import { approvalMessage, canonicalArgs, describeStep, generateSigningKey } from "../src/approvals.js";
import { verifySignature } from "../src/deviceauth.js";
import { Step } from "../src/actions/schemas.js";

let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>, base: string;
const key = generateSigningKey();

beforeAll(async () => {
  ({ pool, drop } = await makeSchema("appr"));
  app = buildApp({ pool, jwtSecret: "a".repeat(40), rateLimitMax: 1000, approvalSigningKey: key.privateKeyB64 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `127.0.0.1:${(app.server.address() as { port: number }).port}`;
});
afterAll(async () => { await app.close(); await drop(); });

let n = 0;
async function user() {
  const creds = { email: `ap${++n}@x.io`, password: "a-long-password-1" };
  const r = await app.inject({ method: "POST", url: "/auth/register", payload: creds });
  const l = await app.inject({ method: "POST", url: "/auth/login", payload: creds });
  return { id: r.json().id as string, token: l.json().token as string };
}
async function pc(userId: string, level = "standard") {
  const dev = newDevice();
  const id = (await pool.query(`INSERT INTO pcs(user_id,name,access_level,device_pubkey) VALUES($1,'pc',$2,$3) RETURNING id`, [userId, level, dev.publicKeyB64])).rows[0].id as string;
  return { id, dev };
}
async function fake(p: { id: string; dev: ReturnType<typeof newDevice> }, reply?: (m: any, ws: WebSocket) => void) {
  const s = signWs(p.dev.privateKey, p.id);
  const ws = new WebSocket(`ws://${base}/ws/connector?pcId=${p.id}`, { headers: { "x-palmdeck-ts": String(s.ts), "x-palmdeck-sig": s.sig } });
  const received: any[] = [];
  ws.on("message", (d) => { const m = JSON.parse(d.toString()); if (m.type === "command") { received.push(m); reply?.(m, ws); } });
  await new Promise<void>((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  await new Promise((r) => setTimeout(r, 150));
  return { ws, received };
}
const ok = (m: any, ws: WebSocket) => ws.send(JSON.stringify({ type: "result", stepId: m.stepId, ok: true, data: { done: true } }));
const H = (t: string) => ({ authorization: `Bearer ${t}` });
const cmd = (t: string, id: string, body: unknown) => app.inject({ method: "POST", url: `/pcs/${id}/commands`, payload: body as object, headers: H(t) });
const decide = (t: string, id: string, decision: string) => app.inject({ method: "POST", url: `/approvals/${id}/decision`, payload: { decision }, headers: H(t) });

describe("canonical encoding (golden vectors, mirrored in the C# tests)", () => {
  const enc = (x: unknown) => canonicalArgs(Step.parse(x));
  it("is stable", () => {
    expect(enc({ action: "system.lock", args: {} })).toBe("");
    expect(enc({ action: "system.shutdown", args: {} })).toBe("delaySeconds=60");
    expect(enc({ action: "system.shutdown", args: { delaySeconds: 0 } })).toBe("delaySeconds=0");
    expect(enc({ action: "app.close", args: { processName: "chrome.exe" } })).toBe("processName=chrome.exe");
    expect(enc({ action: "files.delete", args: { fileRefs: ["f_a", "f_b"] } })).toBe("fileRefs=f_a,f_b");
    expect(enc({ action: "files.print", args: { fileRef: "f_a" } })).toBe("fileRef=f_a");
    expect(approvalMessage("pc1", "st1", "system.shutdown", "delaySeconds=60", "n0nce", 1700000000))
      .toBe("palmdeck-approval-v1|pc1|st1|system.shutdown|delaySeconds=60|n0nce|1700000000");
  });
  it("a print card names the file from the PC's search result, never AI text", () => {
    const pr = Step.parse({ action: "files.print", args: { fileRef: "f_a" } });
    expect(describeStep(pr, [{ name: "invoice.pdf", folder: "Docs" }])).toBe('Print "invoice.pdf" (in Docs) on the default printer');
    expect(describeStep(pr, [{ name: "invoice.pdf" }])).toBe('Print "invoice.pdf" on the default printer');
    expect(describeStep(pr)).toBe("Print one file on the default printer");
  });
  it("a delete card names the file from the PC's search result, never AI text", () => {
    const del = Step.parse({ action: "files.delete", args: { fileRefs: ["f_a"] } });
    expect(describeStep(del, [{ name: "resume.pdf", folder: "Docs" }])).toBe('Move "resume.pdf" (in Docs) to the Recycle Bin');
    expect(describeStep(del, [{ name: "a.zip", folder: "Downloads", size: 5 * 1024 * 1024, modified: "2026-03-04T10:00:00Z" }])).toBe('Move "a.zip" (in Downloads, 5.0 MB, modified 2026-03-04) to the Recycle Bin');
    expect(describeStep(del, [{ name: "a.zip", size: -5, modified: "<script>alert(1)</script>" }])).toBe('Move "a.zip" to the Recycle Bin');   // junk from the PC is dropped, not shown
    expect(describeStep(del)).toBe("Move 1 file(s) to the Recycle Bin");
  });
  it("cards come from validated args", () => {
    expect(describeStep(Step.parse({ action: "app.close", args: { processName: "notepad.exe" } }))).toBe('Close the app "notepad.exe"');
  });
});

describe("approval flow", () => {
  it("risky command → card (202), nothing reaches the PC until Approve; then a verifiable token arrives", async () => {
    const u = await user(); const p = await pc(u.id); const c = await fake(p, ok);
    const res = await cmd(u.token, p.id, { action: "system.shutdown", args: { delaySeconds: 30 } });
    expect(res.statusCode).toBe(202);
    expect(res.json().card).toBe("Shut down this PC in 30 seconds");
    expect(c.received).toHaveLength(0);                                      // still nothing on the PC

    const list = (await app.inject({ method: "GET", url: "/approvals", headers: H(u.token) })).json().items;
    expect(list).toHaveLength(1);

    const d = await decide(u.token, res.json().approvalId, "approve");
    expect(d.json()).toMatchObject({ state: "approved", ok: true });
    expect(c.received).toHaveLength(1);
    const m = c.received[0];
    expect(m).toMatchObject({ action: "system.shutdown", args: { delaySeconds: 30 } });

    // The PC can verify the token with the server public key it pinned at pairing.
    const pub = createPublicKey({ key: Buffer.from(key.publicKeyB64, "base64"), format: "der", type: "spki" });
    const msg = approvalMessage(p.id, m.stepId, "system.shutdown", "delaySeconds=30", m.approval.nonce, m.approval.exp);
    expect(verifySignature(pub, msg, m.approval.sig)).toBe(true);
    // ...and the token is useless for a different argument, PC or step:
    expect(verifySignature(pub, approvalMessage(p.id, m.stepId, "system.shutdown", "delaySeconds=0", m.approval.nonce, m.approval.exp), m.approval.sig)).toBe(false);
    expect(verifySignature(pub, approvalMessage("other-pc", m.stepId, "system.shutdown", "delaySeconds=30", m.approval.nonce, m.approval.exp), m.approval.sig)).toBe(false);
    expect(verifySignature(pub, approvalMessage(p.id, "other-step", "system.shutdown", "delaySeconds=30", m.approval.nonce, m.approval.exp), m.approval.sig)).toBe(false);
    c.ws.close();
  });

  it("reject sends nothing; a decision can only be made once", async () => {
    const u = await user(); const p = await pc(u.id); const c = await fake(p, ok);
    const id = (await cmd(u.token, p.id, { action: "system.lock", args: {} })).json().approvalId;
    expect((await decide(u.token, id, "reject")).json()).toEqual({ state: "rejected" });
    expect((await decide(u.token, id, "approve")).statusCode).toBe(409);
    expect(c.received).toHaveLength(0);
    c.ws.close();
  });

  it("approve twice at once: exactly one command runs", async () => {
    const u = await user(); const p = await pc(u.id); const c = await fake(p, ok);
    const id = (await cmd(u.token, p.id, { action: "system.lock", args: {} })).json().approvalId;
    const [a, b] = await Promise.all([decide(u.token, id, "approve"), decide(u.token, id, "approve")]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect(c.received).toHaveLength(1);
    c.ws.close();
  });

  it("expired approvals cannot be approved", async () => {
    const u = await user(); const p = await pc(u.id); const c = await fake(p, ok);
    const id = (await cmd(u.token, p.id, { action: "system.lock", args: {} })).json().approvalId;
    await pool.query("UPDATE command_approvals SET expires_at = now() - interval '1 second' WHERE id=$1", [id]);
    expect((await decide(u.token, id, "approve")).statusCode).toBe(409);
    expect((await app.inject({ method: "GET", url: "/approvals", headers: H(u.token) })).json().items).toHaveLength(0);
    expect(c.received).toHaveLength(0);
    c.ws.close();
  });

  it("another user cannot see or decide my approval", async () => {
    const u = await user(), evil = await user(); const p = await pc(u.id); const c = await fake(p, ok);
    const id = (await cmd(u.token, p.id, { action: "system.lock", args: {} })).json().approvalId;
    expect((await decide(evil.token, id, "approve")).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/approvals", headers: H(evil.token) })).json().items).toHaveLength(0);
    expect(c.received).toHaveLength(0);
    c.ws.close();
  });

  it("re-checks at approval time: revoked or downgraded PC → denied, nothing sent", async () => {
    const u = await user(); const p = await pc(u.id); const c = await fake(p, ok);
    const id = (await cmd(u.token, p.id, { action: "system.lock", args: {} })).json().approvalId;
    await pool.query("UPDATE pcs SET access_level='basic' WHERE id=$1", [p.id]);
    expect((await decide(u.token, id, "approve")).statusCode).toBe(403);
    expect(c.received).toHaveLength(0);
    c.ws.close();
  });

  it("offline PC: approval stays pending, nothing sent", async () => {
    const u = await user(); const p = await pc(u.id);
    const id = (await cmd(u.token, p.id, { action: "system.lock", args: {} })).json().approvalId;
    const d = await decide(u.token, id, "approve");
    expect(d.statusCode).toBe(409);
    expect(d.json().error).toBe("pc_offline");
    expect((await app.inject({ method: "GET", url: "/approvals", headers: H(u.token) })).json().items).toHaveLength(1);
  });

  it("basic-access PCs never even get a card for risky actions", async () => {
    const u = await user(); const p = await pc(u.id, "basic");
    const res = await cmd(u.token, p.id, { action: "system.shutdown", args: {} });
    expect(res.statusCode).toBe(403);
    expect((await pool.query("SELECT count(*)::int n FROM command_approvals WHERE pc_id=$1", [p.id])).rows[0].n).toBe(0);
  });

  it("bad decision bodies are rejected", async () => {
    const u = await user(); const p = await pc(u.id);
    const id = (await cmd(u.token, p.id, { action: "system.lock", args: {} })).json().approvalId;
    expect((await decide(u.token, id, "maybe")).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: `/approvals/${id}/decision`, payload: { decision: "approve", extra: 1 }, headers: H(u.token) })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: `/approvals/not-a-uuid/decision`, payload: { decision: "approve" }, headers: H(u.token) })).statusCode).toBe(404);
  });

  it("is fully audited", async () => {
    const u = await user(); const p = await pc(u.id); const c = await fake(p, ok);
    const id = (await cmd(u.token, p.id, { action: "system.lock", args: {} })).json().approvalId;
    await decide(u.token, id, "approve");
    const ev = (await pool.query("SELECT event FROM audit_log WHERE pc_id=$1 AND event LIKE ANY(ARRAY['command.%','approval.%','step.%']) ORDER BY id", [p.id])).rows.map((r) => r.event);
    expect(ev).toEqual(["command.approval_requested", "approval.approved", "step.started", "step.succeeded"]);
    c.ws.close();
  });
});

describe("without a signing key", () => {
  it("risky commands answer 409 approval_required and no approval routes exist", async () => {
    const bare = buildApp({ pool, jwtSecret: "b".repeat(40), rateLimitMax: 1000, approvalSigningKey: "" });
    await bare.ready();
    const creds = { email: "nokey@x.io", password: "a-long-password-1" };
    const r = await bare.inject({ method: "POST", url: "/auth/register", payload: creds });
    const t = (await bare.inject({ method: "POST", url: "/auth/login", payload: creds })).json().token;
    const p = await pc(r.json().id);
    const res = await bare.inject({ method: "POST", url: `/pcs/${p.id}/commands`, payload: { action: "system.lock", args: {} }, headers: H(t) });
    expect(res.json()).toEqual({ error: "approval_required" });
    expect((await bare.inject({ method: "GET", url: "/approvals", headers: H(t) })).statusCode).toBe(404);
    await bare.close();
  });
});
