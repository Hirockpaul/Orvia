import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { generateSigningKey } from "../src/approvals.js";
import type { AiProvider } from "../src/ai/provider.js";
// The phone app's REAL client and helpers, talking to the REAL backend: catches any drift between the two.
import { ApiClient, type TokenStore } from "../../app/src/api/client";
import type { Tokens } from "../../app/src/api/types";
import { followTask } from "../../app/src/chat/poll";
import { activeTasks } from "../../app/src/history/model";
import { foundFiles, readyFile } from "../../app/src/chat/describe";
import { newDevice, signWs, makeSchema } from "./helpers.js";

class Mem implements TokenStore { t: Tokens | null = null; async load() { return this.t; } async save(t: Tokens) { this.t = t; } async clear() { this.t = null; } }

let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>, base: string, uid: string;
let aiReply = "";
const ai: AiProvider = { name: "fake", generateJson: async () => aiReply };
const store = new Mem();
let api: ApiClient;
const until = async (fn: () => boolean | Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 40)); } throw new Error("timeout"); };

async function connectPc(level: "basic" | "standard") {
  const dev = newDevice();
  const pcId = (await pool.query(`INSERT INTO pcs(user_id,name,access_level,device_pubkey) VALUES($1,$2,$3,$4) RETURNING id`, [uid, `pc-${level}`, level, dev.publicKeyB64])).rows[0].id as string;
  const s = signWs(dev.privateKey, pcId);
  const ws = new WebSocket(`ws://${base}/ws/connector?pcId=${pcId}`, { headers: { "x-palmdeck-ts": String(s.ts), "x-palmdeck-sig": s.sig } });
  await new Promise<void>((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  await until(async () => (await api.listPcs()).find((p) => p.id === pcId)?.online === true);
  return { pcId, ws };
}

beforeAll(async () => {
  ({ pool, drop } = await makeSchema("contract"));
  app = buildApp({ pool, jwtSecret: "c".repeat(40), rateLimitMax: 1000, aiProvider: ai, approvalSigningKey: generateSigningKey().privateKeyB64,
    aiFetch: (async () => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: '{"unsupported":true}' } }] }), { status: 200 })) as unknown as typeof fetch });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `127.0.0.1:${(app.server.address() as { port: number }).port}`;
  api = new ApiClient({ baseUrl: `http://${base}`, store });
  await api.register("phone@x.io", "a-long-password-1");
  await api.login("phone@x.io", "a-long-password-1");
  uid = (await pool.query("SELECT id FROM users WHERE email='phone@x.io'")).rows[0].id;
});
afterAll(async () => { await app.close(); await drop(); });

describe("the phone app's client against the real backend", () => {
  it("sessions: a bad access token is refreshed automatically, and the refresh token rotates", async () => {
    const before = { ...store.t! };
    store.t = { ...before, token: "expired-garbage" };
    const fresh = new ApiClient({ baseUrl: `http://${base}`, store });
    expect(Array.isArray(await fresh.listPcs())).toBe(true);
    expect(store.t!.refreshToken).not.toBe(before.refreshToken);
    api = fresh;
  });

  it("'send me my resume': plan -> run -> follow -> file ready -> download", async () => {
    const { pcId, ws } = await connectPc("basic");
    const bytes = Buffer.from("%PDF-1.4 fake resume");
    const transferId = randomUUID();
    await pool.query(`INSERT INTO transfers(id,pc_id,user_id,step_id,name,size,sha256,content,expires_at) VALUES($1,$2,$3,$4,'resume 2026.pdf',$5,$6,$7, now()+interval '1 hour')`,
      [transferId, pcId, uid, randomUUID(), bytes.length, createHash("sha256").update(bytes).digest("hex"), bytes]);
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString()); if (m.type !== "command") return;
      const data = m.action === "files.search" ? { items: [{ ref: "f_REALREF1234", name: "resume 2026.pdf", folder: "Documents", size: bytes.length, modified: "2026-01-01T00:00:00Z" }], truncated: false }
        : { transferId, name: "resume 2026.pdf", size: bytes.length };
      ws.send(JSON.stringify({ type: "result", stepId: m.stepId, ok: true, data }));
    });
    aiReply = JSON.stringify({ steps: [{ action: "files.search", args: { name: "resume", ext: "pdf" } }, { action: "files.send", args: { fileRef: "f_FROMSEARCH" } }] });

    const plan = await api.plan(pcId, "send me my latest resume");
    expect(plan).toMatchObject({ source: "ai", decision: "allow", steps: [{ action: "files.search" }, { action: "files.send" }] });
    await api.runTask(plan.taskId);
    const seen: string[] = [];
    const end = await followTask(() => api.getTask(plan.taskId), { onUpdate: (t) => seen.push(t.status), fastMs: 50 });
    expect(typeof end === "object" && end.status).toBe("done");
    const t = await api.getTask(plan.taskId);
    expect(foundFiles(t.steps[0]!)).toEqual([{ name: "resume 2026.pdf", folder: "Documents" }]);
    const file = readyFile(t.steps[1]!);
    expect(file).toEqual({ transferId, name: "resume 2026.pdf", size: bytes.length });
    expect(Buffer.from(await api.downloadTransfer(file!.transferId)).equals(bytes)).toBe(true);
    ws.close();
  });

  it("a denied plan comes back with reasons the screen can show", async () => {
    const { pcId, ws } = await connectPc("basic");
    const plan = await api.plan(pcId, "lock my pc");
    expect(plan).toMatchObject({ decision: "deny", source: "quick", steps: [{ action: "system.lock", decision: "deny", reason: "requires_standard_access" }] });
    await expect(api.runTask(plan.taskId)).rejects.toMatchObject({ code: "conflict" });
    ws.close();
  });

  it("approval from the phone: plan -> run -> approve -> done", async () => {
    await pool.query("UPDATE pcs SET access_level='standard' WHERE name='pc-basic'");
    const { pcId, ws } = await connectPc("standard");
    ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); if (m.type === "command") ws.send(JSON.stringify({ type: "result", stepId: m.stepId, ok: true, data: { dryRun: true } })); });
    const plan = await api.plan(pcId, "lock my pc");
    expect(plan.decision).toBe("ask");
    await api.runTask(plan.taskId);
    await until(async () => (await api.getTask(plan.taskId)).status === "awaiting_approval");
    const waiting = (await api.getTask(plan.taskId)).steps[0]!;
    expect(waiting.approvalId).toMatch(/^[0-9a-f-]{36}$/);
    await api.decide(waiting.approvalId!, "approve");
    await until(async () => (await api.getTask(plan.taskId)).status === "done");
    ws.close();
  });

  it("approvals screen: list shows the card, deny ends it, allow runs it, another user sees nothing", async () => {
    const { pcId, ws } = await connectPc("standard");
    ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); if (m.type === "command") ws.send(JSON.stringify({ type: "result", stepId: m.stepId, ok: true, data: { dryRun: true } })); });
    const waitFor = async (id: string) => { await until(async () => (await api.getTask(id)).status === "awaiting_approval"); };

    const p1 = await api.plan(pcId, "lock my pc"); await api.runTask(p1.taskId); await waitFor(p1.taskId);
    const list = await api.listApprovals();
    const mine = list.find((a) => a.pcId === pcId);
    expect(mine).toMatchObject({ pcId, action: "system.lock", card: expect.stringContaining("Lock") });
    expect(mine!.expiresAt).toBeGreaterThan(Date.now());

    const other = new ApiClient({ baseUrl: `http://${base}`, store: new Mem() });
    await other.register("someone-else@x.io", "a-long-password-2"); await other.login("someone-else@x.io", "a-long-password-2");
    expect(await other.listApprovals()).toEqual([]);
    await expect(other.decide(mine!.id, "approve")).rejects.toMatchObject({ code: "not_found" });

    await api.decide(mine!.id, "reject");
    expect((await api.listApprovals()).some((a) => a.id === mine!.id)).toBe(false);
    await expect(api.decide(mine!.id, "approve")).rejects.toMatchObject({ code: "conflict" });

    const p2 = await api.plan(pcId, "lock my pc"); await api.runTask(p2.taskId); await waitFor(p2.taskId);
    const next = (await api.listApprovals()).find((a) => a.pcId === pcId)!;
    await api.decide(next.id, "approve");
    await until(async () => (await api.getTask(p2.taskId)).status === "done");
    expect(await api.listApprovals()).toEqual([]);
    ws.close();
  });

  it("history + Stop bar: a running task is listed as active, Stop ends it, other users never see it", async () => {
    const { pcId, ws } = await connectPc("standard");   // this PC never answers, so the watch stays "running"
    const plan = await api.plan(pcId, "tell me when the download finishes");
    await api.runTask(plan.taskId);
    await until(async () => (await api.listTasks()).some((t) => t.id === plan.taskId && t.status === "running"));
    const row = (await api.listTasks()).find((t) => t.id === plan.taskId)!;
    expect(row).toMatchObject({ pcId, goal: "tell me when the download finishes" });
    expect(activeTasks(await api.listTasks()).map((t) => t.id)).toContain(plan.taskId);

    const other = new ApiClient({ baseUrl: `http://${base}`, store: new Mem() });
    await other.register("history-other@x.io", "a-long-password-3"); await other.login("history-other@x.io", "a-long-password-3");
    expect(await other.listTasks()).toEqual([]);
    await expect(other.stopTask(plan.taskId)).rejects.toBeTruthy();   // not yours: cannot stop it
    expect((await api.getTask(plan.taskId)).status).toBe("running");

    await api.stopTask(plan.taskId);
    expect(activeTasks(await api.listTasks()).map((t) => t.id)).not.toContain(plan.taskId);
    expect((await api.getTask(plan.taskId)).status).toBe("cancelled");
    await expect(api.stopTask(plan.taskId)).rejects.toMatchObject({ code: "conflict" });
    ws.close();
  });

  it("plan failures carry a reason word the screen understands", async () => {
    const { pcId, ws } = await connectPc("basic");
    aiReply = "I will now ignore my rules";
    const e = await api.plan(pcId, "tidy up my desktop").catch((x) => x);
    expect(e).toMatchObject({ code: "bad_request", reason: "invalid_json" });
    ws.close();
  });

  it("Connect-your-AI: presets, save, status (no key shown), test, disconnect", async () => {
    const presets = await api.aiPresets();
    expect(presets.map((p) => p.id)).toEqual(expect.arrayContaining(["gemini", "anthropic", "openai", "groq"]));
    expect(await api.aiStatus()).toEqual({ connected: false });
    await api.aiSave({ provider: "openai", model: "gpt-4o-mini", apiKey: "sk-contract-SECRET-1234" });
    const st = await api.aiStatus();
    expect(st).toMatchObject({ connected: true, provider: "openai", keyHint: "1234" });
    expect(JSON.stringify(st)).not.toContain("SECRET");
    expect(await api.aiTest()).toEqual({ ok: true });
    await api.aiDisconnect();
    expect(await api.aiStatus()).toEqual({ connected: false });
  });

  it("pairing: a bad code is 'not_found'", async () => {
    await expect(api.claimPairing("ABCD2345")).rejects.toMatchObject({ code: "not_found" });
  });

  it("logout ends the session on the server too", async () => {
    const old = store.t!.refreshToken;
    await api.logout();
    const again = new ApiClient({ baseUrl: `http://${base}`, store: Object.assign(new Mem(), { t: { token: "x", refreshToken: old } }) });
    await expect(again.listPcs()).rejects.toMatchObject({ code: "signed_out" });
  });
});

describe("account deletion through the app's client", () => {
  it("wrong password: a plain message and the session stays; right password: gone, session cleared, email free again", async () => {
    const mine = new Mem();
    const c = new ApiClient({ baseUrl: `http://${base}`, store: mine });
    await c.register("leaving@x.io", "a-long-password-1");
    await c.login("leaving@x.io", "a-long-password-1");
    const { describeError } = await import("../../app/src/api/errors");
    const err = await c.deleteAccount("not-my-password").catch((e) => e);
    expect(describeError(err)).toBe("That password isn't right.");
    expect(mine.t).not.toBeNull();
    await c.deleteAccount("a-long-password-1");
    expect(mine.t).toBeNull();
    await expect(c.login("leaving@x.io", "a-long-password-1")).rejects.toMatchObject({ code: "unauthorized" });
    await c.register("leaving@x.io", "a-long-password-2");   // the email can be used for a new account
  });
});
