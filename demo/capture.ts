// Records the README screenshots and the ~60 s demo video.
//
// WHAT IS REAL: the backend, the C# connector (dry-run: lock/shutdown never touch this machine), Postgres, the signed
// approvals, and the phone app's own code (Expo WEB build, phone-sized window, in headless Chromium).
// WHAT IS NOT: this is not a phone, and not a Windows PC. The "AI" is a tiny scripted stand-in that answers the one
// file-search goal (so no API key is needed). Pairing is done with the same HTTP calls the app makes (the camera step
// cannot run in a browser).
//
//   Needs: Postgres up (cd backend && npm run db:up), connector built (cd connector && dotnet build Palmdeck.Connector -c Release),
//          web build of the app:  cd app && npx expo export --platform web --output-dir <WEB_DIST>
//   Run:   WEB_DIST=<dir> npx tsx capture.ts          (output: demo/out/*.png and demo/out/palmdeck-demo.webm)
process.loadEnvFile(new URL("../backend/.env", import.meta.url));
process.chdir(new URL("../backend", import.meta.url).pathname);   // migrate() reads ./migrations
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, renameSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import pg from "pg";
import { chromium } from "playwright-core";
import { generateSigningKey } from "../backend/src/approvals.js";
import { migrate } from "../backend/src/migrate.js";

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, "demo/out");
const WEB_DIST = process.env.WEB_DIST ?? "";
if (!WEB_DIST || !existsSync(join(WEB_DIST, "index.html"))) throw new Error("set WEB_DIST to the expo web export folder");
const BACKEND = 3197, WEB = 3196, AI = 3195;
const base = `http://127.0.0.1:${BACKEND}`, webBase = `http://127.0.0.1:${WEB}`;
const dll = join(root, "connector/Palmdeck.Connector/bin/Release/net8.0/Palmdeck.Connector.dll");
const dotnetDir = join(process.env.HOME ?? "", ".dotnet");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const procs: ChildProcess[] = []; const servers: Server[] = [];
let lines: string[] = [];

function spawnLogged(cmd: string, args: string[], opts: Parameters<typeof spawn>[2]) {
  const c = spawn(cmd, args, { ...opts, stdio: ["pipe", "pipe", "pipe"] }); procs.push(c);
  const feed = (d: Buffer) => lines.push(...d.toString().split("\n").map((l) => l.replace(/\r$/, "")));
  c.stdout?.on("data", feed); c.stderr?.on("data", feed); return c;
}
async function waitLine(re: RegExp, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const l = lines.find((x) => re.test(x)); if (l) return l.match(re)!; await sleep(50); }
  throw new Error(`timed out waiting for ${re}\n${lines.slice(-10).join("\n")}`);
}

async function main() {
  mkdirSync(out, { recursive: true });
  // --- throwaway database schema (never touches real data)
  const schema = `demo_${Date.now()}`;
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const u = new URL(process.env.DATABASE_URL!); u.searchParams.set("options", `-c search_path=${schema},public`);
  const pool = new pg.Pool({ connectionString: u.toString() }); await migrate(pool);

  // --- scripted AI stand-in (OpenAI-compatible): the only goal it understands is the resume search
  servers.push(createServer((req, res) => {
    req.resume(); req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ steps: [{ action: "files.search", args: { name: "resume", ext: "pdf" } }] }) } }] }));
    });
  }).listen(AI, "127.0.0.1"));

  // --- static server for the app's web build (single-page: unknown paths get index.html)
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".ttf": "font/ttf", ".map": "application/json" };
  servers.push(createServer((req, res) => {
    const p = decodeURIComponent((req.url ?? "/").split("?")[0]!);
    let f = resolve(WEB_DIST, "." + p);
    if (!f.startsWith(resolve(WEB_DIST)) || !existsSync(f) || statSync(f).isDirectory()) f = join(WEB_DIST, "index.html");
    res.setHeader("content-type", types[extname(f)] ?? "application/octet-stream"); res.end(readFileSync(f));
  }).listen(WEB, "127.0.0.1"));

  // --- backend
  const key = generateSigningKey().privateKeyB64;
  spawnLogged(process.execPath, ["--import", "tsx", "src/server.ts"], { cwd: join(root, "backend"), env: { ...process.env, PORT: String(BACKEND), HOST: "127.0.0.1", DATABASE_URL: u.toString(), JWT_SECRET: "d".repeat(48), APPROVAL_SIGNING_KEY: key, NODE_ENV: "test", PALMDECK_ALLOW_PRIVATE_AI_URLS: "1", PALMDECK_CORS_ORIGINS: webBase } });
  for (let i = 0; i < 200; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* starting */ } await sleep(50); }

  let token = "";
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); return { status: r.status, json: t ? JSON.parse(t) : null };
  };
  const creds = { email: "demo@palmdeck.example", password: "demo-password-123" };
  await api("POST", "/auth/register", creds);
  token = (await api("POST", "/auth/login", creds)).json.token;
  const ai = await api("PUT", "/ai/settings", { provider: "openai", model: "demo-model", baseUrl: `http://127.0.0.1:${AI}/v1`, apiKey: "demo-key-0000" });
  if (ai.status !== 204) throw new Error("AI settings failed " + ai.status);

  // --- dummy files + real connector, paired through the real flow (code -> claim -> owner Allow)
  const files = mkdtempSync(join(tmpdir(), "palmdeck-demo-files-")); const state = mkdtempSync(join(tmpdir(), "palmdeck-demo-state-"));
  for (const n of ["Resume_2026.pdf", "Resume_old.pdf", "holiday-photos.zip", "notes.txt"]) writeFileSync(join(files, n), `dummy ${n}`);
  lines = [];
  const conn = spawnLogged("dotnet", [dll, "pair"], { env: { ...process.env, PATH: `${dotnetDir}:${process.env.PATH}`, PALMDECK_URL: base, PALMDECK_PC_NAME: "Home PC", PALMDECK_STATE_DIR: state, PALMDECK_APPROVED_FOLDERS: files, PALMDECK_DRY_RUN: "1", DOTNET_NOLOGO: "1" } });
  const code = (await waitLine(/Pairing code:\s+([A-Z0-9]{8})/))[1]!;
  if ((await api("POST", "/pairing/claim", { code })).status !== 200) throw new Error("claim failed");
  await waitLine(/wants to control THIS PC/); conn.stdin!.write("standard\n");
  await waitLine(/Paired as PC/);
  for (let i = 0; i < 100; i++) { const l = (await api("GET", "/pcs")).json; if (l?.[0]?.online) break; await sleep(100); }

  // --- the phone app (web build), phone-sized window, recorded
  const browser = await chromium.launch({ executablePath: process.env.CHROME ?? join(process.env.HOME ?? "", ".cache/ms-playwright/chromium-1248/chrome-linux64/chrome"), args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, recordVideo: { dir: join(out, "raw"), size: { width: 390, height: 780 } } });
  const page = await ctx.newPage();
  page.on("response", (r) => { if (r.url().startsWith(base)) console.log("RESP", r.status(), r.request().method(), r.url().replace(base, "")); });
  page.on("request", (r) => { if (!r.url().startsWith(webBase)) console.log("REQ", r.method(), r.url()); });
  page.on("requestfailed", (r) => console.log("REQFAIL", r.url(), r.failure()?.errorText));
  page.on("console", (m) => { if (m.type() === "error") console.log("CONSOLE", m.text().slice(0, 200)); });
  const shot = (name: string) => page.screenshot({ path: join(out, `${name}.png`) });
  await page.goto(webBase + "/?bare=1"); await page.waitForSelector("text=Your phone is the remote"); await sleep(800);

  await page.getByLabel("Server").fill(base); await page.getByLabel("Email").fill(creds.email); await page.getByLabel("Password").fill(creds.password);
  await sleep(500); await shot("01-sign-in");
  await page.getByText("Sign in", { exact: true }).last().click();
  await page.waitForSelector("text=What should Palmdeck do?"); await sleep(1200); await shot("02-chat-empty");

  const say = async (goal: string) => { const f = page.getByLabel("What should Palmdeck do?"); await f.pressSequentially(goal, { delay: 45 }); await sleep(400); await page.getByText("Send", { exact: true }).click(); };

  await say("find my resume");
  await page.waitForSelector("text=Here's the plan"); await sleep(900); await shot("03-plan-search");
  await page.getByText("Run", { exact: true }).click();
  await page.waitForSelector("text=Resume_2026.pdf", { timeout: 20_000 }); await sleep(1200); await shot("04-search-result");

  await say("lock my pc");
  await page.waitForSelector("text=Here's the plan >> nth=1"); await sleep(700);
  await page.getByText("Run", { exact: true }).last().click();
  await page.waitForSelector("text=Approve", { timeout: 20_000 }); await sleep(1200); await shot("05-approval-asked");
  await page.getByText("Approve", { exact: true }).click();
  await sleep(2500); await shot("06-approved-done");

  await say("shut down the pc in 10 minutes");
  await page.waitForSelector("text=Here's the plan >> nth=2"); await sleep(700);
  await page.getByText("Run", { exact: true }).last().click();
  await page.waitForSelector("text=Reject", { timeout: 20_000 }); await sleep(1000);
  await page.getByText("Reject", { exact: true }).click(); await sleep(2500); await shot("07-rejected");

  await page.getByText("History", { exact: true }).first().click().catch(() => {}); await sleep(2000); await shot("08-history");
  await sleep(1500);
  const video = page.video(); await ctx.close(); await browser.close();
  renameSync(await video!.path(), join(out, "palmdeck-demo.webm"));
  rmSync(join(out, "raw"), { recursive: true, force: true });

  // --- evidence it was the real thing: what the audit log recorded
  const audit = (await pool.query("SELECT event FROM audit_log ORDER BY id")).rows.map((r) => r.event);
  writeFileSync(join(out, "audit-events.txt"), audit.join("\n") + "\n");
  console.log("audit events:", audit.join(", "));
  await cleanup(admin, pool, schema, files, state);
}

async function cleanup(admin?: pg.Pool, pool?: pg.Pool, schema?: string, ...dirs: string[]) {
  for (const p of procs) p.kill("SIGKILL");
  for (const s of servers) s.close();
  await pool?.end().catch(() => {});
  if (admin && schema) { await admin.query(`DROP SCHEMA ${schema} CASCADE`).catch(() => {}); await admin.end().catch(() => {}); }
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}

main().then(() => process.exit(0), async (e) => { console.error(e); await cleanup(); process.exit(1); });
void readdirSync;
