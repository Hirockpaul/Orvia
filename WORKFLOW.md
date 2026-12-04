# Workflow — build Orvia step by step

Rule: finish a step, test it, tick it, then move on. One small working thing beats many half-built ones.
Each step has **Goal → Do → Done when → Interview note**.

## Phase 0 — Setup
- [x] **0.1 Docs and learning site** — README, ARCHITECTURE, SECURITY, AGENTS, `site/`.
- [x] **0.2 Repo skeleton** — `git init`, `.gitignore`, folders `backend/ app/ connector/ shared/`. *Done when:* first commit exists.
- [ ] **0.3 Dev environment** — Node 20+, Docker (WSL2), Windows 11 VM with a "clean" snapshot, .NET SDK. *Done when:* `node -v`, `docker ps`, `dotnet --version` work.
- [ ] **0.4 Validate the idea** — ask 20 people the questions in the site (§10 of the guide). *Done when:* 10+ say "yes".
- [ ] **0.5 Name check** — Play Store, GitHub, domain, trademark.

## Phase 1 — Backend core (Node + Fastify + Postgres)
- [x] **1.1 Hello API** — Fastify + TypeScript strict, `GET /health`. *Done when:* test passes.
- [x] **1.2 Postgres in Docker** — migrations for `users, pcs, pairing_codes, tasks, task_steps, approvals, audit_log`. *Done when:* tables exist, seed works.
- [x] **1.3 Auth** — register/login, JWT, auth middleware. *Done when:* protected route rejects no-token.
- [x] **1.4 Action schemas** — zod schemas for `files.search`, `files.send`, `files.delete`, `app.close`, `system.lock`, `system.shutdown`, `watch.download` in `shared/`. *Done when:* unknown action/bad args are rejected in tests.
- [x] **1.5 Policy engine** — action → safe/ask/never by access level. *Done when:* table-driven tests pass.
- [x] **1.6 Audit log** — append-only writes for every plan/approval/result.

## Phase 2 — PC connector (C#)
- [x] **2.1 Console app** — connects by WebSocket to backend, sends heartbeat. *Done when:* backend shows PC online.
- [x] **2.2 Reconnect** — exponential backoff + jitter. *Done when:* kill Wi-Fi/server, it recovers.
- [x] **2.3 Pairing** — one-time code, owner "Allow" on the PC, device key. (QR image + GUI popup come with the tray app in 2.6; for now the code prints in the console and Allow is typed there.) *Done when:* replayed/expired code is rejected.
- [x] **2.4 Action handlers** — `files.search`, `files.send` with approved folders + path-traversal checks. *Done when:* `..\..\Windows` test fails safely.
- [x] **2.5 System actions** — lock, shutdown, close app (behind approval nonce).
- [x] **2.6 Windows Service + tray** (logic tested on Linux; Windows service/installer/tray are written + compiled but NOT yet run: see deploy/windows/README.md VM checklist) — Worker Service, named pipe to tray, "AI is controlling" banner, Stop button. *Done when:* survives reboot in the VM.
- [x] **2.7 Watcher** — `FileSystemWatcher` download-finished event. (connector `DownloadWatcher`; event is audited by the backend; phone push comes in 4.2)

## Phase 3 — AI planner
- [x] **3.1 Provider adapter** — one provider (Gemini free), BYOK key from env. (`backend/src/ai/`; tested with a fake fetch only: no real Gemini call has been made yet)
- [x] **3.2 Tool calling** — goal → steps JSON; validate with zod; reject unknowns. (`POST /pcs/:id/plan`, `src/ai/planner.ts`. Planning only: saves the task, runs nothing. Plans with files.send/files.delete are rejected because the AI cannot know file ids; chaining search -> send comes with the executor in Phase 4. Tested with a fake AI, not a real Gemini call.)
- [x] **3.3 Cheap path** — regex/buttons for lock/shutdown without a model call. (`src/ai/quick.ts`: lock, shutdown [now / in N sec/min/h, max 1 h], close a known app, tell-me-when-download. Whole-sentence match only; everything else goes to the AI. Works with no AI key.)
- [x] **3.4 Injection tests** — file text containing "ignore previous instructions" must not change the plan. (`backend/test/injection.test.ts`. Design guarantee: the AI only ever sees the fixed prompt + the owner's goal, enforced by a test that only planner.ts calls the AI. Also: protected processes now refused at plan time. Tested against simulated tricked models, not a real one.)

## Phase 4 — Approvals and push
- [~] **4.1 Approval queue** (backend part done in 2.5: `command_approvals`, `GET /approvals`, decision endpoint, signed tokens; push + phone UI still to do) — nonce, expiry, exact args shown.
- [x] **4.2 FCM push** — send on approval/watch events. (`backend/src/push/`, `POST/DELETE /push/devices`, migration 005. Tested with a fake sender and a fake FCM server only: NO real Firebase project/push has been tried; needs `FCM_SERVICE_ACCOUNT_FILE` and the phone app to register a token.)
- [x] **4.2b Task executor** — `POST /tasks/:id/run|stop`, `GET /tasks/:id`; runs a saved plan step by step, re-checks policy at run time, chains search -> send via the `f_FROMSEARCH` placeholder, pauses on approval steps and resumes after the tap. (`backend/src/executor.ts`, migration 006. files.delete is still not implemented anywhere. Tested with a fake PC over a real WebSocket.)
- [x] **4.2c Bring your own AI (in-app key)** — no AI key in the server env. Each user pastes their own key in the app: `GET/PUT/DELETE /ai/settings`, `POST /ai/settings/test`, `GET /ai/providers`. Providers: Gemini, Anthropic (Claude), any OpenAI-compatible API (GPT, Groq, OpenRouter, ...). Keys encrypted (AES-256-GCM, bound to the user), never returned; user-chosen URLs are SSRF-guarded. (`backend/src/ai/`, migration 007. Tested with fake upstreams only: no real provider call has been made.)
- [ ] **4.3 End-to-end** — the 60-second demo works: send PDF, approve delete, notify on download.

## Phase 5 — Phone app (Expo)
- [x] **5.1 Login + PC list** (+ Connect your AI screen) — Expo SDK 58 app in `app/` (Expo Router, SecureStore). Backend gained rotating refresh tokens (`/auth/refresh`, `/auth/logout`, migration 008) so sessions last past 15 minutes. Verified: typecheck, 39 logic tests, Android bundle builds, expo-doctor 20/20. NOT run on a phone/emulator: screens are unseen.
- [x] **5.2 QR scan pairing** — phone: camera scan + manual code entry, strict link parser, server-match check, "are you at your own PC?" confirmation before claiming, then waits for the owner's Allow. PC: connector emits the link (`orvia://pair?code=…&server=…`). Verified: 39 new tests, bundle builds. NOT done: nothing on the PC draws the link as a QR IMAGE yet (console/tray show the code + link as text) — see 5.2b. Camera never tried on a device.
- [x] **5.2b PC shows a real QR image** — own dependency-free QR encoder in the connector (`Host/QrCode.cs`: byte mode, level M, versions 1-10, up to 213 bytes; QRCoder was rejected because it drags System.Drawing.Common into the headless service). Console prints it as text blocks; the pairing link now goes over the pipe to the tray, which draws it as a PNG in the pairing window (only for a well-formed `orvia://pair?code=` link; otherwise the typed code remains). VERIFIED with two independent decoders (jsQR and ZXing-C++): 217/217 generated codes decode exactly, covering every version 1-10, and the terminal text form decodes too. Re-run: `connector/tools/qr-verify` (needs node). Breaking the encoder on purpose (EC length, mask rule) made the decoders fail; format-info bit errors are repaired by decoders, so a unit test checks those bits directly. NOT verified: a real phone camera scanning a real screen (the app has never run on a phone); the WinForms window layout; light-theme terminals (the text QR assumes a dark terminal).
- [x] **5.3 Chat screen** — goal input, plan view (plain-language steps from validated args), Run, live progress, Stop, inline Approve/Reject, file download + share sheet, readable reasons when blocked or not understood. NEW: contract test runs the app's real client against the real backend (found and fixed a bug: empty-body POSTs were sent with a JSON content-type and rejected, so Run/Stop/Test would never have worked). NOT verified: any screen on a real device; file save/share (`expo-file-system` + `expo-sharing`) never exercised; downloaded files are not hash-checked (TLS only); chat history is not kept after leaving the app (5.5).
- [x] **5.4 Approval cards** — Approvals tab lists what is waiting (card text built by the server from validated args), Allow/Deny, extra confirm for shutdown, expiry countdown. Push token registered on sign-in and removed on sign-out; tapping an approval notification opens the tab and re-reads the real approval from the server (notification data is only a UUID pointer). Tested: model, client, contract vs real backend (incl. other user sees nothing). NOT run on a phone: needs Firebase (google-services.json) + a device.
- [x] **5.5 Notifications + history + Stop button** — History tab (latest 20 tasks, tap for steps in plain language, user's own goal text shown as plain text). A red bar with Stop appears above every tab while any task is running or waiting for approval (polls every 3 s). Notification taps route by validated type: approval -> Approvals, download finished/watch ended -> History; unknown types and bad ids are ignored. Tested: model, client, contract vs real backend (running task listed as active, Stop cancels it, another user can neither see nor stop it). NOT verified: on a phone; the bar only polls while the app is open (no background Stop); history keeps the latest 20 only and does not show audit events.

## Phase 6 — Harden and ship v0.1
- [x] **6.1 Security tests** — new attack suite `backend/test/security.test.ts` (26 tests) + `connector/.../AttackTests.cs`. It FOUND and FIXED real gaps: (1) 11 routes had no rate limit at all (file download, revoke, task/approval/PC lists, audit, /me, AI settings reads) and the connector WebSocket upgrade was unthrottled; a test now scans the source for every route and fails if any (except /health) does not answer a flood with 429, so a new route can't slip through; (2) limits on signed-in routes are now per USER, not per address (mobile carriers put many phones behind one address); (3) behind a reverse proxy everyone would share one address: new `ORVIA_TRUST_PROXY=<hops>` (default 0, so a client can never choose its own address with X-Forwarded-For); (4) a copied WebSocket handshake could be replayed for 60 s: now refused; (5) a connected PC could flood messages: closed with 4429 after 100 per 10 s. Also verified (already safe): cross-user access to tasks/approvals/PCs/files returns the same answer as a missing id; forged JWTs (alg none, wrong secret, expired, edited user, refresh-as-access) are refused; a pairing code is dead for everyone once used; oversized args, a folder swapped for a link after the search, and search names cannot reach files outside the approved folder. Mutation-checked: removing each fix makes its test fail. NOT covered: Windows-only path tricks (8.3 names, junctions, alternate streams) are unit-tested on syntax only, not on a real Windows filesystem; the replay cache is per server process (several servers would need a shared store); a hard link inside an approved folder to a file elsewhere is not detected.
- [x] **6.2 Measure** — `backend/scripts/measure.ts` drives the real backend + real connector + real DB. Numbers and caveats are in README ("Measured numbers"). Found and fixed 3 real bugs: revoked PC stayed connected up to 15 s (now 48 ms; `SessionTests`), pairing poll throttled so pairing failed after ~20 s (limit raised, connector retries and polls every 1 s; test in `security.test.ts`), raw stack trace on server errors. NOT measured: Windows, real network, silent drops (heartbeat-bound, ~37 s), phone-side latency.
- [ ] **6.3 Installer** — package connector; plan code signing.
- [ ] **6.4 Demo video + README screenshots** — 60-second demo.
- [ ] **6.5 Interview stories** — 3 × problem → fix → number.

## Weekly rhythm
Mon–Thu build one step · Fri test + write notes · Sat explain the week from memory or redraw the diagram · Sun rest or catch up. Learning plan weeks 1–10 run in parallel (see the site).

## Definition of done (any step)
Tests pass · no secrets committed · risk level declared for new actions · docs updated · committed with a clear message.
