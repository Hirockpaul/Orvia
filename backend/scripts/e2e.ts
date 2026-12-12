// Step 4.3, end to end with REAL parts: the backend code (in this process, listening on a real port, real Postgres schema),
// the real C# connector (separate process, dry-run so nothing on this machine is deleted/locked), a real WebSocket, real pairing.
// Only two things are fakes: the AI (a scripted planner, so no key is needed) and push (a recorder instead of Firebase).
//   The "60-second demo": 1) send me my PDF   2) delete a file: asked on the phone, approve   3) tell me when the download finishes
//   Needs: Postgres up (npm run db:up), connector built:  (cd ../connector && dotnet build Palmdeck.Connector -c Release)
//   Run:   npx tsx scripts/e2e.ts      (exit code 0 = every check passed)
import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { buildApp } from "../src/app.js";
import type { AiProvider } from "../src/ai/provider.js";
import { generateSigningKey } from "../src/approvals.js";
import type { PushMessage } from "../src/push/sender.js";
import { migrate } from "../src/migrate.js";

const dll = resolve(import.meta.dirname, "../../connector/Palmdeck.Connector/bin/Release/net8.0/Palmdeck.Connector.dll");
const dotnetDir = join(process.env.HOME ?? "", ".dotnet");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + extra}`); if (!ok) failures++; };
async function until(fn: () => Promise<boolean> | boolean, what: string, ms = 20_000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await sleep(50); } throw new Error("timed out: " + what); }

const kids: ChildProcess[] = [];
async function main() {
  process.env.NODE_ENV = "test";   // quiet logs
  if (!existsSync(dll)) throw new Error("build the connector first (Release)");
  const schema = `e2e_${Date.now()}`;
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const u = new URL(process.env.DATABASE_URL!); u.searchParams.set("options", `-c search_path=${schema},public`);
  const pool = new pg.Pool({ connectionString: u.toString() }); await migrate(pool);
  const cleanup = async () => { for (const k of kids) k.kill("SIGKILL"); await pool.end().catch(() => {}); await admin.query(`DROP SCHEMA ${schema} CASCADE`).catch(() => {}); await admin.end().catch(() => {}); };

  let aiReply = "";
  const ai: AiProvider = { name: "scripted", generateJson: async () => aiReply };
  const pushes: PushMessage[] = [];
  const app = buildApp({ pool, jwtSecret: "e".repeat(40), aiProvider: ai, approvalSigningKey: generateSigningKey().privateKeyB64, rateLimitMax: 1000,
    pushSender: { send: async (_t, m) => { pushes.push(m); return "ok"; } } });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  let token = "";
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); return { status: r.status, json: t && t.startsWith("{") ? JSON.parse(t) : null, raw: t };
  };
  try {
    const creds = { email: "e2e@x.io", password: "a-long-password-1" };
    await api("POST", "/auth/register", creds); token = (await api("POST", "/auth/login", creds)).json.token;
    await api("POST", "/push/devices", { token: "fcm-token-e2e-AAAAAAAAAAAAAAAA" });

    // --- a PC with dummy files, paired through the real flow
    const files = mkdtempSync(join(tmpdir(), "palmdeck-e2e-files-")); const state = mkdtempSync(join(tmpdir(), "palmdeck-e2e-state-"));
    const pdf = join(files, "Resume_2026.pdf"); const pdfBytes = Buffer.from("%PDF-1.4 dummy resume " + "x".repeat(2000));
    writeFileSync(pdf, pdfBytes);
    const old = join(files, "old-invoice.txt"); writeFileSync(old, "dummy invoice");
    const lines: string[] = [];
    const c = spawn("dotnet", [dll, "pair"], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, PATH: `${dotnetDir}:${process.env.PATH}`, PALMDECK_URL: base, PALMDECK_STATE_DIR: state, PALMDECK_APPROVED_FOLDERS: files, PALMDECK_DRY_RUN: "1", DOTNET_NOLOGO: "1" } });
    kids.push(c);
    const feed = (d: Buffer) => lines.push(...d.toString().split("\n"));
    c.stdout.on("data", feed); c.stderr.on("data", feed);
    const line = async (re: RegExp) => { await until(() => lines.some((l) => re.test(l)), String(re)); return lines.find((l) => re.test(l))!.match(re)!; };
    const code = (await line(/Pairing code:\s+([A-Z0-9]{8})/))[1]!;
    check("pairing: claim the code", (await api("POST", "/pairing/claim", { code })).status === 200);
    await line(/wants to control THIS PC/); c.stdin.write("standard\n");
    const pcId = (await line(/Paired as PC ([0-9a-f-]{36})/))[1]!;
    await until(async () => (await api("GET", "/pcs")).json.items?.find((p: { id: string }) => p.id === pcId)?.online === true, "PC online");
    check("the PC is online", true);

    const plan = async (goal: string, steps?: unknown[]) => { if (steps) aiReply = JSON.stringify({ steps }); const r = await api("POST", `/pcs/${pcId}/plan`, { goal }); if (r.status !== 201) throw new Error(`plan ${r.status} ${r.raw}`); return r.json.taskId as string; };
    const task = async (id: string) => (await api("GET", `/tasks/${id}`)).json;
    const waitStatus = (id: string, s: string) => until(async () => (await task(id)).status === s, `task ${id} -> ${s}`);
    const audit = async () => (await pool.query("SELECT event, detail_json FROM audit_log ORDER BY id")).rows as { event: string; detail_json: Record<string, unknown> }[];

    // --- 1) "send me my resume"
    const t1 = await plan("send me my latest resume", [{ action: "files.search", args: { name: "resume", ext: "pdf" } }, { action: "files.send", args: { fileRef: "f_FROMSEARCH" } }]);
    await api("POST", `/tasks/${t1}/run`); await waitStatus(t1, "done");
    const sent = (await task(t1)).steps[1].result;
    const dl = await fetch(`${base}/transfers/${sent.transferId}`, { headers: { authorization: `Bearer ${token}` } });
    const got = Buffer.from(await dl.arrayBuffer());
    check("1. the phone downloads the exact PDF bytes (sha256 equal)", dl.status === 200 && createHash("sha256").update(got).digest("hex") === createHash("sha256").update(pdfBytes).digest("hex"));
    check("1. the PC never exposed a path to the backend", !JSON.stringify(await task(t1)).includes(files));

    // --- 2) delete: waits for the phone; reject leaves everything; approve -> the PC runs it (dry-run here)
    const delSteps = [{ action: "files.search", args: { name: "old-invoice" } }, { action: "files.delete", args: { fileRefs: ["f_FROMSEARCH"] } }];
    const t2 = await plan("delete my old invoice", delSteps);
    await api("POST", `/tasks/${t2}/run`); await waitStatus(t2, "awaiting_approval");
    const pend = (await api("GET", "/approvals")).json.items[0];
    check("2. nothing was deleted while waiting for the phone", existsSync(old) && !(await audit()).some((a) => a.event === "step.succeeded" && a.detail_json.action === "files.delete"));
    check("2. the approval card names the exact file, its size and date", new RegExp(`^Move "old-invoice.txt" \\(in ${files.split("/").pop()}, 13 B, modified \\d{4}-\\d{2}-\\d{2}\\) to the Recycle Bin$`).test(pend.card), pend.card);
    await until(() => pushes.some((m) => m.body === pend.card), "approval push");
    check("2. a push notification asked the owner", true);
    await api("POST", `/approvals/${pend.id}/decision`, { decision: "reject" }); await waitStatus(t2, "cancelled");
    check("2. Reject: task cancelled, file untouched", existsSync(old));

    const t3 = await plan("delete my old invoice", delSteps);
    await api("POST", `/tasks/${t3}/run`); await waitStatus(t3, "awaiting_approval");
    const pend2 = (await api("GET", "/approvals")).json.items[0];
    await api("POST", `/approvals/${pend2.id}/decision`, { decision: "approve" }); await waitStatus(t3, "done");
    const res = (await task(t3)).steps[1].result;
    check("2. Approve: the PC carried it out with a verified signature (dry-run: file kept, nothing really recycled)", res.recycled === 1 && res.dryRun === true && existsSync(old), JSON.stringify(res));
    const ev = (await audit()).map((a) => a.event);
    check("2. audit has plan, approval request, approval and result", ["plan.created", "command.approval_requested", "approval.approved", "step.succeeded"].every((e) => ev.includes(e)));

    // --- 2b) print: a PDF is printable (dry-run here: nothing reaches a printer); a script is refused by the PC even though it was approved
    const printPdf = [{ action: "files.search", args: { name: "resume", ext: "pdf" } }, { action: "files.print", args: { fileRef: "f_FROMSEARCH" } }];
    const t5 = await plan("print my resume", printPdf);
    await api("POST", `/tasks/${t5}/run`); await waitStatus(t5, "awaiting_approval");
    const pend5 = (await api("GET", "/approvals")).json.items[0];
    check("2b. print waits for the phone and the card names the file", new RegExp(`^Print "Resume_2026.pdf" \\(in ${files.split("/").pop()}\\) on the default printer$`).test(pend5.card), pend5.card);
    check("2b. nothing was printed while waiting", !(await audit()).some((a) => a.event === "step.succeeded" && a.detail_json.action === "files.print"));
    await api("POST", `/approvals/${pend5.id}/decision`, { decision: "approve" });
    await until(async () => ["done", "failed"].includes((await task(t5)).status), "print task to finish");
    const pr = (await task(t5)).steps[1].result ?? {};
    if ((await task(t5)).status !== "done") console.log("   print step:", JSON.stringify((await task(t5)).steps[1]).slice(0, 300));
    check("2b. Approve: the PC printed it with a verified signature (dry-run: no real printer)", pr.dryRun === true && /^print Resume_2026\.pdf$/.test(String(pr.action)), JSON.stringify(pr));

    writeFileSync(join(files, "cleanup-script.bat"), "echo dummy");
    const t6 = await plan("print my script", [{ action: "files.search", args: { name: "cleanup-script" } }, { action: "files.print", args: { fileRef: "f_FROMSEARCH" } }]);
    await api("POST", `/tasks/${t6}/run`); await waitStatus(t6, "awaiting_approval");
    const pend6 = (await api("GET", "/approvals")).json.items[0];
    await api("POST", `/approvals/${pend6.id}/decision`, { decision: "approve" }); await waitStatus(t6, "failed");
    check("2b. a script is refused by the PC even with an approval (not printable)", (await task(t6)).steps[1].result?.error === "not_printable", JSON.stringify((await task(t6)).steps[1]));

    // --- 3) "tell me when the download finishes"
    const t4 = await plan("tell me when the download finishes");
    await api("POST", `/tasks/${t4}/run`); await waitStatus(t4, "done");
    check("3. the watcher started on the PC", (await task(t4)).steps[0].result.watching === true);
    await sleep(500);
    writeFileSync(join(files, "setup-installer.exe"), "dummy download");           // a download "finishes"
    await until(() => pushes.some((m) => m.title === "Download finished"), "download push", 30_000);
    check("3. the phone got 'Download finished' (push) and it is in the audit log", (await audit()).some((a) => a.event === "watch.download_finished"));
    check("3. the push carries no file name or path", !JSON.stringify(pushes.filter((m) => m.title === "Download finished")).includes("setup-installer"));

    rmSync(files, { recursive: true, force: true }); rmSync(state, { recursive: true, force: true });
  } finally { await app.close().catch(() => {}); await cleanup(); }
}
main().then(() => { console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nall end-to-end checks passed"); process.exit(failures ? 1 : 0); }, (e) => { console.error(e); for (const k of kids) k.kill("SIGKILL"); process.exit(1); });
