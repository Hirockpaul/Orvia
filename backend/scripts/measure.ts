// Measures how long the core PC <-> phone moments take, using REAL processes: the backend (own throwaway database schema),
// the real C# connector (dry-run mode), and the same HTTP calls the phone app makes.
//   Needs: Postgres up (npm run db:up), connector built:  (cd ../connector && dotnet build Palmdeck.Connector -c Release)
//   Run:   npx tsx scripts/measure.ts [trials]
// Everything runs on ONE machine over loopback, so network time is ~0. Read the numbers as "the software's own cost".
import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import pg from "pg";
import { generateSigningKey } from "../src/approvals.js";
import { migrate } from "../src/migrate.js";

const TRIALS = Number(process.argv[2] ?? 10);
const PORT = 3199;
const BASE = `http://127.0.0.1:${PORT}`;
const backendDir = resolve(import.meta.dirname, "..");
const dll = resolve(backendDir, "../connector/Palmdeck.Connector/bin/Release/net8.0/Palmdeck.Connector.dll");
const dotnetDir = join(process.env.HOME ?? "", ".dotnet");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();

// ------------------------------------------------------------------------------------------------ helpers
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!;
  return { n: s.length, min: s[0]!, median: q(0.5), p95: q(0.95), max: s[s.length - 1]! };
};
const fmt = (x: number) => (x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${x.toFixed(0)} ms`);

class Proc {
  lines: { t: number; text: string }[] = [];
  private buf = "";
  exited: Promise<number | null>;
  constructor(public child: ChildProcess) {
    const feed = (d: Buffer) => { this.buf += d.toString(); let i; while ((i = this.buf.indexOf("\n")) >= 0) { this.lines.push({ t: now(), text: this.buf.slice(0, i).replace(/\r$/, "") }); this.buf = this.buf.slice(i + 1); } };
    child.stdout?.on("data", feed); child.stderr?.on("data", feed);
    this.exited = new Promise((res) => child.on("exit", (c) => res(c)));
  }
  /** First line (from `from` onwards) matching the pattern; returns its arrival time and the regex match. */
  async waitFor(re: RegExp, timeoutMs = 20_000, from = 0): Promise<{ t: number; m: RegExpMatchArray }> {
    const end = now() + timeoutMs;
    while (now() < end) {
      const hit = this.lines.find((l) => l.t >= from && re.test(l.text));
      if (hit) return { t: hit.t, m: hit.text.match(re)! };
      await sleep(5);
    }
    throw new Error(`timed out waiting for ${re}; last lines:\n${this.lines.slice(-8).map((l) => l.text).join("\n")}`);
  }
  async kill(signal: NodeJS.Signals = "SIGKILL") { this.child.kill(signal); await Promise.race([this.exited, sleep(3000)]); }
}

const children: Proc[] = [];
let schema = "", adminPool: pg.Pool, pool: pg.Pool, backend: Proc | null = null;
const secrets = { jwt: "m".repeat(48), key: generateSigningKey().privateKeyB64 };

async function startBackend() {
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set("options", `-c search_path=${schema},public`);
  const p = new Proc(spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: backendDir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", DATABASE_URL: url.toString(), JWT_SECRET: secrets.jwt, APPROVAL_SIGNING_KEY: secrets.key, NODE_ENV: "test" },
  }));
  backend = p; children.push(p);
  const t0 = now();
  for (let i = 0; i < 400; i++) { try { if ((await fetch(`${BASE}/health`)).ok) return now() - t0; } catch { /* not up yet */ } await sleep(25); }
  throw new Error("backend did not start:\n" + p.lines.slice(-10).map((l) => l.text).join("\n"));
}

let token = "";
const api = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
};
// "Online" is read from the audit log (the server writes connector.online the moment the socket is accepted), straight from the
// database: polling the HTTP API this fast would be (rightly) throttled by the rate limiter.
const onlineEvents = async (pcId: string) => Number((await pool.query("SELECT count(*) n FROM audit_log WHERE pc_id=$1 AND event='connector.online'", [pcId])).rows[0].n);
async function waitUntil(fn: () => Promise<boolean>, timeoutMs = 30_000, stepMs = 15) {
  const end = now() + timeoutMs;
  while (now() < end) { if (await fn()) return now(); await sleep(stepMs); }
  throw new Error("timed out");
}

// The server allows 10 new pairings per minute per address (production limit, left untouched). Pace ourselves under it.
let lastPairStart = 0;
async function paceUnderPairingLimit() { const wait = lastPairStart + 6500 - now(); if (wait > 0) await sleep(wait); lastPairStart = now(); }

/** Pairs a fresh connector process through the same steps a person goes through, timing each. Leaves it running and online. */
async function pairNewConnector(files: string, claimDelayMs = 0) {
  const state = mkdtempSync(join(tmpdir(), "palmdeck-measure-state-"));
  await paceUnderPairingLimit();
  const t0 = now();
  const c = new Proc(spawn("dotnet", [dll, "pair"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, PATH: `${dotnetDir}:${process.env.PATH}`, PALMDECK_URL: BASE, PALMDECK_STATE_DIR: state, PALMDECK_APPROVED_FOLDERS: files, PALMDECK_DRY_RUN: "1", DOTNET_NOLOGO: "1" },
  }));
  children.push(c);
  const code = await c.waitFor(/Pairing code:\s+([A-Z0-9]{8})/);
  if (claimDelayMs) await sleep(claimDelayMs);                                       // a person finding their phone
  const claim = await api("POST", "/pairing/claim", { code: code.m[1] });          // the phone scans/types the code
  const tClaimed = now();
  if (claim.status !== 200) throw new Error("claim failed " + claim.status);
  const ask = await c.waitFor(/wants to control THIS PC/);                           // the PC's owner is asked to Allow
  c.child.stdin!.write("standard\n");                                                // (a person would take a few seconds here: not measured)
  const tAllowed = now();
  const paired = await c.waitFor(/Paired as PC ([0-9a-f-]{36})/);
  const pcId = paired.m[1]!;
  const tOnline = await waitUntil(async () => (await onlineEvents(pcId)) >= 1);
  return { c, pcId, state, t: { codeShown: code.t - t0, claimToPrompt: ask.t - tClaimed, allowToPaired: paired.t - tAllowed, pairedToOnline: tOnline - paired.t, codeToOnline: tOnline - code.t } };
}

// ------------------------------------------------------------------------------------------------ main
const results: Record<string, number[]> = {};
const add = (k: string, v: number) => (results[k] ??= []).push(v);

async function main() {
  schema = `measure_${Date.now()}`;
  adminPool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await adminPool.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(process.env.DATABASE_URL!); url.searchParams.set("options", `-c search_path=${schema},public`);
  pool = new pg.Pool({ connectionString: url.toString() });
  await migrate(pool);

  const bootMs = await startBackend();
  const creds = { email: "measure@x.io", password: "a-long-password-1" };
  await api("POST", "/auth/register", creds);
  token = (await api("POST", "/auth/login", creds)).json.token;

  const files = mkdtempSync(join(tmpdir(), "palmdeck-measure-files-"));
  mkdirSync(join(files, "docs"));
  for (let i = 0; i < 200; i++) writeFileSync(join(files, "docs", `report-${i}.txt`), `dummy ${i}`);   // dummy files only
  console.log(`backend up in ${fmt(bootMs)} (process start to /health). ${TRIALS} trials per measurement.\n`);

  // ---- 1. pairing (no human think-time) -------------------------------------------------------------
  // ---- 2. revoke: one fresh PC per trial (a revoked PC cannot be reused)
  process.stdout.write("pairing + revoke ");
  for (let i = 0; i < TRIALS; i++) {
    const p = await pairNewConnector(files);
    for (const [k, v] of Object.entries(p.t)) add(`pair.${k}`, v);
    await sleep(300);
    const t0 = now();
    const r = await api("POST", `/pcs/${p.pcId}/revoke`);
    const tApi = now();
    if (r.status !== 200) throw new Error("revoke failed");
    const stopped = await p.c.waitFor(/not retrying/, 20_000, t0);
    add("revoke.apiReturns", tApi - t0);
    add("revoke.pcNoticesAndStops", stopped.t - t0);
    await p.c.kill("SIGKILL"); rmSync(p.state, { recursive: true, force: true });
    process.stdout.write(".");
  }
  console.log();

  // ---- 2b. a person who takes their time: claim the code 25 s late (found in 6.2: the PC used to give up after ~20 s)
  process.stdout.write("slow person (claim after 25 s) ");
  { const p = await pairNewConnector(files, 25_000); add("pair.slowPersonSucceeded(1=yes)", 1); await p.c.kill("SIGKILL"); rmSync(p.state, { recursive: true, force: true }); }
  console.log("paired");

  // ---- 3. command round trip: phone -> backend -> PC -> backend -> phone (file search, safe, no approval) -------------
  process.stdout.write("command round trip ");
  const live = await pairNewConnector(files);
  for (let i = 0; i < 5; i++) await api("POST", `/pcs/${live.pcId}/commands`, { action: "files.search", args: { name: "report-1" } }); // warm up
  for (let i = 0; i < TRIALS * 3; i++) {
    const t0 = now();
    const r = await api("POST", `/pcs/${live.pcId}/commands`, { action: "files.search", args: { name: `report-${i}` } });
    if (r.status !== 200 || !r.json.ok) throw new Error("command failed: " + JSON.stringify(r));
    add("command.fileSearchRoundTrip", now() - t0);
  }
  console.log();

  // ---- 4. reconnect after the server goes away ---------------------------------------------------------------------
  // A fresh connector per trial: the PC's retry delay only resets after a connection that lasted 30 s, so reusing one
  // process would measure an ever-growing delay (that "flapping" case is described in the notes, not measured here).
  for (const outageMs of [1000, 5000]) {
    process.stdout.write(`reconnect after a ${outageMs / 1000} s outage `);
    for (let i = 0; i < TRIALS; i++) {
      const p = await pairNewConnector(files);
      await sleep(500);
      const tKill = now();
      const before = await onlineEvents(p.pcId);
      await backend!.kill("SIGKILL");                                             // the server vanishes (a crash or a deploy)
      const dropped = await p.c.waitFor(/reconnecting in/, 20_000, tKill);       // the PC notices
      add(`reconnect.${outageMs / 1000}s.pcNoticesDrop`, dropped.t - tKill);
      await sleep(outageMs);
      await startBackend();
      const tUp = now();                                                          // /health answers again
      const tOnline = await waitUntil(async () => (await onlineEvents(p.pcId)) > before, 120_000);
      add(`reconnect.${outageMs / 1000}s.onlineAfterServerReturns`, tOnline - tUp);
      add(`reconnect.${outageMs / 1000}s.offlineTotal`, tOnline - tKill);
      await p.c.kill("SIGKILL"); rmSync(p.state, { recursive: true, force: true });
      process.stdout.write(".");
    }
    console.log();
  }
  await live.c.kill("SIGKILL"); rmSync(live.state, { recursive: true, force: true });
}

function report() {
  const rows = Object.entries(results).map(([k, v]) => ({ k, ...stats(v) }));
  const w = Math.max(...rows.map((r) => r.k.length));
  console.log("\n" + "measurement".padEnd(w) + "   n   min        median     p95        max");
  for (const r of rows) console.log(r.k.padEnd(w) + `  ${String(r.n).padStart(2)}  ${fmt(r.min).padEnd(10)} ${fmt(r.median).padEnd(10)} ${fmt(r.p95).padEnd(10)} ${fmt(r.max)}`);
  console.log(`\nmachine: ${cpus()[0]?.model}, ${cpus().length} threads, ${(totalmem() / 2 ** 30).toFixed(0)} GB, node ${process.version}, ${process.platform}`);
  console.log(JSON.stringify(Object.fromEntries(rows.map((r) => [r.k, r]))));
}

try { await main(); report(); }
catch (e) { console.error("\nMEASUREMENT FAILED:", e); process.exitCode = 1; }
finally {
  for (const c of children) { try { c.child.kill("SIGKILL"); } catch { /* already gone */ } }
  await sleep(200);
  try { await pool?.end(); await adminPool?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await adminPool?.end(); } catch { /* best effort */ }
}
