import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import "dotenv/config";
import type pg from "pg";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { generateSigningKey } from "../src/approvals.js";
import type { AiProvider } from "../src/ai/provider.js";
import type { PushMessage } from "../src/push/sender.js";
import { newDevice, signWs, makeSchema } from "./helpers.js";
import { recoverInterrupted } from "../src/executor.js";

interface Cmd { stepId: string; action: string; args: Record<string, unknown>; approval?: { id: string; nonce: string; exp: number; sig: string } }
type Handler = (c: Cmd) => { ok: boolean; data?: Record<string, unknown>; error?: string } | null; // null = never answer

let pool: pg.Pool, drop: () => Promise<void>, app: ReturnType<typeof buildApp>, base: string;
let token: string, other: string, uid: string;
let aiReply = "";
const ai: AiProvider = { name: "fake", generateJson: async () => aiReply };
const pushes: PushMessage[] = [];
const seen: Cmd[] = [];
let handler: Handler = () => ({ ok: true, data: {} });
const h = (t: string) => ({ authorization: `Bearer ${t}` });
const until = async (fn: () => boolean | Promise<boolean>, ms = 4000) => { for (let i = 0; i < ms / 40; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 40)); } throw new Error("timeout"); };

const SEARCH_SEND = JSON.stringify({ steps: [{ action: "files.search", args: { name: "resume", ext: "pdf" } }, { action: "files.send", args: { fileRef: "f_FROMSEARCH" } }] });
const ITEMS = { items: [{ ref: "f_REAL1AAAA", name: "resume-2026.pdf", folder: "Docs", size: 10, modified: "2026-01-01T00:00:00Z" }, { ref: "f_REAL2BBBB", name: "resume-old.pdf", folder: "Docs", size: 9, modified: "2020-01-01T00:00:00Z" }] };

let n = 0;
async function setup(level: "basic" | "standard" | "full" = "standard") {
  const dev = newDevice();
  const pcId = (await pool.query(`INSERT INTO pcs(user_id,name,access_level,device_pubkey) VALUES($1,$2,$3,$4) RETURNING id`, [uid, `pc${++n}`, level, dev.publicKeyB64])).rows[0].id as string;
  const s = signWs(dev.privateKey, pcId);
  const ws = new WebSocket(`ws://${base}/ws/connector?pcId=${pcId}`, { headers: { "x-palmdeck-ts": String(s.ts), "x-palmdeck-sig": s.sig } });
  await new Promise<void>((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  await until(async () => (await app.inject({ method: "GET", url: "/pcs", headers: h(token) })).json().items.find((p: { id: string }) => p.id === pcId)?.online === true);
  ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type !== "command") return;
    seen.push(m);
    const r = handler(m);
    if (r) ws.send(JSON.stringify({ type: "result", stepId: m.stepId, ...r }));
  });
  return { pcId, ws };
}
const plan = async (pcId: string, goal: string, t = token) => app.inject({ method: "POST", url: `/pcs/${pcId}/plan`, headers: h(t), payload: { goal } });
const run = (taskId: string, t = token) => app.inject({ method: "POST", url: `/tasks/${taskId}/run`, headers: h(t) });
const task = async (taskId: string) => (await app.inject({ method: "GET", url: `/tasks/${taskId}`, headers: h(token) })).json();

beforeAll(async () => {
  ({ pool, drop } = await makeSchema("exec"));
  app = buildApp({ pool, jwtSecret: "e".repeat(40), rateLimitMax: 1000, aiProvider: ai, approvalSigningKey: generateSigningKey().privateKeyB64,
    pushSender: { send: async (_t, m) => { pushes.push(m); return "ok"; } } });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const mk = async (email: string) => {
    const c = { email, password: "a-long-password-1" };
    const r = await app.inject({ method: "POST", url: "/auth/register", payload: c });
    return { id: r.json().id as string, token: (await app.inject({ method: "POST", url: "/auth/login", payload: c })).json().token as string };
  };
  const u = await mk("e1@x.io"); token = u.token; uid = u.id; other = (await mk("e2@x.io")).token;
  await app.inject({ method: "POST", url: "/push/devices", headers: h(token), payload: { token: "fcm-token-exec-AAAAAAAAAAAA" } });
});
afterAll(async () => { await app.close(); await drop(); });
beforeEach(() => { seen.length = 0; pushes.length = 0; handler = () => ({ ok: true, data: {} }); });

describe("search -> send chain ('send me my resume')", () => {
  it("the planner accepts the placeholder, the executor swaps in the PC's real ref", async () => {
    const { pcId } = await setup("basic");
    handler = (c) => (c.action === "files.search" ? { ok: true, data: ITEMS } : { ok: true, data: { transferId: "t-1", name: "resume-2026.pdf", size: 10 } });
    aiReply = SEARCH_SEND;
    const p = await plan(pcId, "send me my latest resume pdf");
    expect(p.statusCode).toBe(201);
    expect(p.json().steps.map((s: { action: string }) => s.action)).toEqual(["files.search", "files.send"]);
    expect((await run(p.json().taskId)).statusCode).toBe(202);
    await until(async () => (await task(p.json().taskId)).status === "done");
    expect(seen.map((c) => c.action)).toEqual(["files.search", "files.send"]);
    expect(seen[1]!.args).toEqual({ fileRef: "f_REAL1AAAA" });               // the newest hit, a ref the PC made
    const t = await task(p.json().taskId);
    expect(t.steps.map((s: { status: string }) => s.status)).toEqual(["done", "done"]);
    expect(t.steps[1].result).toMatchObject({ transferId: "t-1" });
    expect(t.steps[1].args).toEqual({ fileRef: "f_REAL1AAAA" });             // what really ran is recorded
  });

  it("no match: the send never reaches the PC and the task fails clearly", async () => {
    const { pcId } = await setup("basic");
    handler = () => ({ ok: true, data: { items: [] } });
    aiReply = SEARCH_SEND;
    const p = await plan(pcId, "send my resume");
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "failed");
    expect(seen.map((c) => c.action)).toEqual(["files.search"]);
    expect((await task(p.json().taskId)).steps[1]).toMatchObject({ status: "failed", result: { error: "no_matching_file" } });
  });

  it("a failing step stops the task and blocks the rest", async () => {
    const { pcId } = await setup("basic");
    handler = () => ({ ok: false, error: "outside_approved_folders" });
    aiReply = SEARCH_SEND;
    const p = await plan(pcId, "send my resume");
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "failed");
    const t = await task(p.json().taskId);
    expect(t.steps.map((s: { status: string }) => s.status)).toEqual(["failed", "blocked"]);
    expect(seen).toHaveLength(1);
  });

  it("the placeholder is rejected anywhere else: real-looking ids, no preceding search, the direct command route", async () => {
    const { pcId } = await setup("basic");
    for (const steps of [
      [{ action: "files.send", args: { fileRef: "f_FROMSEARCH" } }],                                                    // no search before it
      [{ action: "files.search", args: { name: "a" } }, { action: "system.lock", args: {} }, { action: "files.send", args: { fileRef: "f_FROMSEARCH" } }],
      [{ action: "files.search", args: { name: "a" } }, { action: "files.send", args: { fileRef: "f_guessedByAI" } }],
      [{ action: "files.delete", args: { fileRefs: ["f_FROMSEARCH"] } }],                                               // delete without a search
      [{ action: "files.search", args: { name: "a" } }, { action: "files.delete", args: { fileRefs: ["f_FROMSEARCH", "f_FROMSEARCH"] } }], // never a list
      [{ action: "files.search", args: { name: "a" } }, { action: "files.delete", args: { fileRefs: ["f_guessedByAI"] } }],
      [{ action: "files.print", args: { fileRef: "f_FROMSEARCH" } }],                                                   // print without a search
      [{ action: "files.search", args: { name: "a" } }, { action: "files.print", args: { fileRef: "f_guessedByAI" } }],
    ]) {
      aiReply = JSON.stringify({ steps });
      expect((await plan(pcId, "x")).statusCode).toBe(422);
    }
    const r = await app.inject({ method: "POST", url: `/pcs/${pcId}/commands`, headers: h(token), payload: { action: "files.send", args: { fileRef: "f_FROMSEARCH" } } });
    expect(r.statusCode).toBe(400);
    expect(seen).toHaveLength(0);
  });
});

describe("approval steps pause the task", () => {
  it("lock: waits, pushes the card, approve -> the PC gets a signed token -> task done", async () => {
    const { pcId } = await setup("standard");
    handler = () => ({ ok: true, data: { dryRun: true } });
    const p = await plan(pcId, "lock my pc");           // cheap path
    expect(p.json().source).toBe("quick");
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "awaiting_approval");
    expect(seen).toHaveLength(0);                       // nothing runs before the tap
    const t = await task(p.json().taskId);
    expect(t.steps[0]).toMatchObject({ status: "awaiting_approval", approvalId: expect.any(String) });
    await until(() => pushes.some((m) => m.body === "Lock this PC"));
    const d = await app.inject({ method: "POST", url: `/approvals/${t.steps[0].approvalId}/decision`, headers: h(token), payload: { decision: "approve" } });
    expect(d.statusCode).toBe(200);
    await until(async () => (await task(p.json().taskId)).status === "done");
    expect(seen[0]).toMatchObject({ action: "system.lock", approval: { id: t.steps[0].approvalId } });
    expect(seen[0]!.approval!.sig.length).toBeGreaterThan(40);
  });

  it("reject cancels the task and nothing is sent", async () => {
    const { pcId } = await setup("standard");
    const p = await plan(pcId, "shutdown in 30 seconds");
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "awaiting_approval");
    const aid = (await task(p.json().taskId)).steps[0].approvalId;
    await app.inject({ method: "POST", url: `/approvals/${aid}/decision`, headers: h(token), payload: { decision: "reject" } });
    await until(async () => (await task(p.json().taskId)).status === "cancelled");
    expect(seen).toHaveLength(0);
    expect((await task(p.json().taskId)).steps[0].status).toBe("blocked");
  });

  it("search then lock: the safe step runs, the risky one waits", async () => {
    const { pcId } = await setup("standard");
    handler = (c) => (c.action === "files.search" ? { ok: true, data: ITEMS } : { ok: true, data: {} });
    aiReply = JSON.stringify({ steps: [{ action: "files.search", args: { name: "a" } }, { action: "system.lock", args: {} }] });
    const p = await plan(pcId, "find a then lock");
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "awaiting_approval");
    expect(seen.map((c) => c.action)).toEqual(["files.search"]);
  });

  it("search then delete: the card names the exact file, the signed approval carries ITS real ref, only one file", async () => {
    const { pcId } = await setup("standard");
    handler = (c) => (c.action === "files.search" ? { ok: true, data: ITEMS } : { ok: true, data: { recycled: 1 } });
    aiReply = JSON.stringify({ steps: [{ action: "files.search", args: { name: "resume" } }, { action: "files.delete", args: { fileRefs: ["f_FROMSEARCH"] } }] });
    const p = await plan(pcId, "delete my resume");
    expect(p.statusCode).toBe(201);
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "awaiting_approval");
    expect(seen.map((c) => c.action)).toEqual(["files.search"]);                 // the delete has NOT been sent
    const t = await task(p.json().taskId);
    const ap = (await app.inject({ method: "GET", url: "/approvals", headers: h(token) })).json().items.find((a: { id: string }) => a.id === t.steps[1].approvalId);
    expect(ap.card).toBe('Move "resume-2026.pdf" (in Docs, 10 B, modified 2026-01-01) to the Recycle Bin');
    await app.inject({ method: "POST", url: `/approvals/${t.steps[1].approvalId}/decision`, headers: h(token), payload: { decision: "approve" } });
    await until(async () => (await task(p.json().taskId)).status === "done");
    expect(seen[1]).toMatchObject({ action: "files.delete", args: { fileRefs: ["f_REAL1AAAA"] }, approval: { id: t.steps[1].approvalId } });
  });

  it("search then print: nothing is sent until the owner approves; the card names the file and the approval carries ITS real ref", async () => {
    const { pcId } = await setup("standard");
    handler = (c) => (c.action === "files.search" ? { ok: true, data: ITEMS } : { ok: true, data: { printed: true } });
    aiReply = JSON.stringify({ steps: [{ action: "files.search", args: { name: "resume" } }, { action: "files.print", args: { fileRef: "f_FROMSEARCH" } }] });
    const p = await plan(pcId, "print my resume");
    expect(p.statusCode).toBe(201);
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "awaiting_approval");
    expect(seen.map((c) => c.action)).toEqual(["files.search"]);                 // the print has NOT been sent
    const t = await task(p.json().taskId);
    const ap = (await app.inject({ method: "GET", url: "/approvals", headers: h(token) })).json().items.find((a: { id: string }) => a.id === t.steps[1].approvalId);
    expect(ap.card).toBe('Print "resume-2026.pdf" (in Docs) on the default printer');
    await app.inject({ method: "POST", url: `/approvals/${t.steps[1].approvalId}/decision`, headers: h(token), payload: { decision: "approve" } });
    await until(async () => (await task(p.json().taskId)).status === "done");
    expect(seen[1]).toMatchObject({ action: "files.print", args: { fileRef: "f_REAL1AAAA" }, approval: { id: t.steps[1].approvalId } });
  });

  it("a basic-access PC can never be asked to print", async () => {
    const { pcId } = await setup("basic");
    handler = (c) => (c.action === "files.search" ? { ok: true, data: ITEMS } : { ok: true, data: {} });
    aiReply = JSON.stringify({ steps: [{ action: "files.search", args: { name: "resume" } }, { action: "files.print", args: { fileRef: "f_FROMSEARCH" } }] });
    const p = await plan(pcId, "print my resume");
    if (p.statusCode === 201) { await run(p.json().taskId); await until(async () => ["failed", "blocked", "done"].includes((await task(p.json().taskId)).status)); }
    expect(seen.map((c) => c.action)).not.toContain("files.print");
  });

  it("search then delete, but the search found nothing: fails, nothing is asked or sent", async () => {
    const { pcId } = await setup("standard");
    handler = (c) => (c.action === "files.search" ? { ok: true, data: { items: [] } } : { ok: true, data: {} });
    aiReply = JSON.stringify({ steps: [{ action: "files.search", args: { name: "zzz" } }, { action: "files.delete", args: { fileRefs: ["f_FROMSEARCH"] } }] });
    const p = await plan(pcId, "delete zzz");
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "failed");
    expect(seen.map((c) => c.action)).toEqual(["files.search"]);
    expect((await task(p.json().taskId)).steps[1]).toMatchObject({ status: "failed" });
  });

  it("Stop kills the waiting approval: a late tap is refused", async () => {
    const { pcId } = await setup("standard");
    const p = await plan(pcId, "lock my pc");
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "awaiting_approval");
    const aid = (await task(p.json().taskId)).steps[0].approvalId;
    expect((await app.inject({ method: "POST", url: `/tasks/${p.json().taskId}/stop`, headers: h(token) })).statusCode).toBe(200);
    expect((await task(p.json().taskId)).status).toBe("cancelled");
    expect((await app.inject({ method: "POST", url: `/approvals/${aid}/decision`, headers: h(token), payload: { decision: "approve" } })).statusCode).toBe(409);
    expect(seen).toHaveLength(0);
    expect((await app.inject({ method: "POST", url: `/tasks/${p.json().taskId}/stop`, headers: h(token) })).statusCode).toBe(409); // already over
  });

  it("an approval nobody answers cancels the task", async () => {
    const { pcId } = await setup("standard");
    const p = await plan(pcId, "lock my pc");
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "awaiting_approval");
    await pool.query("UPDATE command_approvals SET expires_at = now() - interval '1 second' WHERE task_id=$1", [p.json().taskId]);
    expect((await task(p.json().taskId)).status).toBe("cancelled");
  });
});

describe("safety re-checks at run time", () => {
  it("a PC downgraded after planning is denied when the task runs", async () => {
    const { pcId } = await setup("standard");
    const p = await plan(pcId, "lock my pc");
    await pool.query("UPDATE pcs SET access_level='basic' WHERE id=$1", [pcId]);
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "failed");
    expect((await task(p.json().taskId)).steps[0]).toMatchObject({ status: "blocked", result: { error: "requires_standard_access" } });
    expect(seen).toHaveLength(0);
  });

  it("a PC revoked after planning gets nothing", async () => {
    const { pcId } = await setup("basic");
    aiReply = JSON.stringify({ steps: [{ action: "files.search", args: { name: "a" } }] });
    const p = await plan(pcId, "find a");
    await pool.query("UPDATE pcs SET revoked_at=now() WHERE id=$1", [pcId]);
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "failed");
    expect(seen).toHaveLength(0);
  });

  it("an offline PC fails the step, it does not hang", async () => {
    const { pcId, ws } = await setup("basic");
    aiReply = JSON.stringify({ steps: [{ action: "files.search", args: { name: "a" } }] });
    const p = await plan(pcId, "find a");
    ws.close();
    await until(async () => !(await app.inject({ method: "GET", url: "/pcs", headers: h(token) })).json().items.find((x: { id: string }) => x.id === pcId).online);
    await run(p.json().taskId);
    await until(async () => (await task(p.json().taskId)).status === "failed");
    expect((await task(p.json().taskId)).steps[0].result).toEqual({ error: "pc_offline" });
  });
});

describe("task routes", () => {
  it("run once only, owner only, valid ids only", async () => {
    const { pcId } = await setup("basic");
    handler = () => ({ ok: true, data: { items: [] } });
    aiReply = JSON.stringify({ steps: [{ action: "files.search", args: { name: "a" } }] });
    const p = await plan(pcId, "find a");
    const id = p.json().taskId;
    expect((await run(id, other)).statusCode).toBe(404);
    expect((await run("nope")).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/tasks/${id}/run` })).statusCode).toBe(401);
    const [a, b] = await Promise.all([run(id), run(id)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([202, 409]);          // exactly one winner
    await until(async () => (await task(id)).status === "done");
    expect(seen).toHaveLength(1);                                             // ran once
    expect((await run(id)).statusCode).toBe(409);
    expect((await app.inject({ method: "GET", url: `/tasks/${id}`, headers: h(other) })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/tasks/${id}/stop`, headers: h(other) })).statusCode).toBe(409);
    const listed = (await app.inject({ method: "GET", url: "/tasks", headers: h(token) })).json().items;
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.find((t: { id: string }) => t.id === id).first_action).toBe("files.search");   // the phone draws an icon from this
    expect((await app.inject({ method: "GET", url: "/tasks", headers: h(other) })).json().items).toEqual([]);
  });

  it("a denied plan cannot be run", async () => {
    const { pcId } = await setup("basic");
    const p = await plan(pcId, "lock my pc");        // basic PC may not lock
    expect(p.statusCode).toBe(403);
    expect((await run(p.json().taskId)).statusCode).toBe(409);
  });
});

describe("server restart mid-task (recoverInterrupted)", () => {
  it("fails a task stuck in 'running', marks its live step failed and the rest blocked; leaves approval waits alone", async () => {
    const { pcId } = await setup("standard");
    const ins = async (status: string) => (await pool.query(
      "INSERT INTO tasks(user_id, pc_id, goal_text, status) VALUES ($1,$2,'g',$3) RETURNING id", [uid, pcId, status])).rows[0].id as string;
    const step = (t: string, idx: number, status: string) => pool.query(
      "INSERT INTO task_steps(task_id, idx, action, args_json, risk, status) VALUES ($1,$2,'system.lock','{}','safe',$3)", [t, idx, status]);
    const stuck = await ins("running"); await step(stuck, 0, "done"); await step(stuck, 1, "running"); await step(stuck, 2, "pending");
    const waiting = await ins("awaiting_approval"); await step(waiting, 0, "awaiting_approval");
    const finished = await ins("done"); await step(finished, 0, "done");

    expect(await recoverInterrupted(pool)).toBeGreaterThanOrEqual(1);

    const t = await task(stuck);
    expect(t.status).toBe("failed");
    expect(t.steps.map((s: { status: string }) => s.status)).toEqual(["done", "failed", "blocked"]);
    expect(t.steps[1].result).toEqual({ error: "server_restarted" });
    expect((await task(waiting)).status).toBe("awaiting_approval");
    expect((await task(finished)).status).toBe("done");
    const a = await pool.query("SELECT 1 FROM audit_log WHERE event='task.interrupted' AND detail_json->>'taskId'=$1", [stuck]);
    expect(a.rowCount).toBe(1);
    expect(await recoverInterrupted(pool)).toBe(0); // idempotent: nothing left to recover
  });
});
