# Architecture — Palmdeck

> "Your phone is the remote. AI is the hands."
> Status: design only (v0.1 target). No app, backend or connector code exists yet.

## 1. Goals and non-goals
**Goals (v0.1):** pair a PC securely, send goals from a phone, run only safe validated actions, ask for approval on risky ones, notify when watched events happen.
**Non-goals (v0.1):** screen mirroring/control, browser control, MCP, multi-agent, iOS, scan (v0.2). Print (`files.print`) was added in v0.2 work.

## 2. System context
```
 ┌─────────────┐  HTTPS / WSS   ┌────────────────────┐  WebSocket (PC dials out)  ┌────────────────┐
 │ Phone app    │ ─────────────▶ │ Backend (Fastify)   │ ◀───────────────────────── │ PC Connector    │
 │ React Native │ ◀───────────── │ auth · policy · AI  │ ──────────────────────────▶ │ C# service+tray │
 └─────────────┘   push (FCM)   └──────┬──────────────┘                            └────────────────┘
                                         │
                       ┌─────────────────┼──────────────────┐
                       ▼                 ▼                  ▼
                  PostgreSQL        AI provider         Firebase FCM
```

## 3. Components
| Component | Responsibility | Tech |
|---|---|---|
| Phone app | Chat/voice input, approval cards, notifications, Stop, history | React Native + Expo, TypeScript |
| API gateway | REST for phone, auth, rate limits | Fastify |
| Relay | Holds one WebSocket per connected PC, routes commands/results | Fastify + `ws` |
| Planner | Goal text → list of actions via AI tool calling; schema-validates output | Gemini/Groq/Ollama |
| Policy engine | Maps action → risk (safe/ask/never) per access level | TypeScript module |
| Approval queue | Creates approval requests, expiry, nonce, push | Postgres + FCM |
| Watcher scheduler | Stores watch rules, receives events, triggers notifications | Job queue |
| Audit log | Append-only record of plans, approvals, results | Postgres |
| Connector service | Executes validated actions; re-checks policy; always-on | C# .NET Worker Service |
| Tray app | Allow popup, "AI is controlling" banner, Stop, screenshots (later) | C# (WPF/WinForms) |
| IPC | Service ⇄ tray | Named pipe |

## 4. Key decisions
| Decision | Why |
|---|---|
| PC connects **out** via WebSocket | Works behind NAT/firewalls; no inbound ports |
| **Closed list of named actions**, no shell | LLM output is untrusted; small testable surface |
| Policy checked in backend **and** connector | Defence in depth; connector doesn't trust backend |
| Service + tray split | Session 0 isolation: services can't show UI |
| Direct Windows APIs first | Most reliable; scripting/screen control only later |
| BYOK AI, simple commands without AI | Cost control and privacy |
| Event-driven watchers (`FileSystemWatcher`) | No polling, ~0% CPU |

## 5. Data model (PostgreSQL, sketch)
```
users(id, email, created_at)
devices_phone(id, user_id, push_token, revoked_at)
pcs(id, user_id, name, access_level, device_pubkey, last_seen, revoked_at)
pairing_codes(id, pc_id, code_hash, expires_at, used_at)
tasks(id, user_id, pc_id, goal_text, status, created_at)
task_steps(id, task_id, idx, action, args_json, risk, status, result_json)
approvals(id, step_id, nonce, state, expires_at, decided_at)
watches(id, pc_id, kind, params_json, state)
audit_log(id, ts, actor, pc_id, event, detail_json)   -- append-only
```

## 6. Protocols
**Phone → Backend (REST):** `POST /tasks {pcId, goal}` · `GET /tasks/:id` · `POST /approvals/:id {decision}` · `POST /pairing/claim {code}` · `POST /pcs/:id/revoke`
**Backend ⇄ Connector (WebSocket, JSON):**
```json
{ "type":"command", "taskId":"t1", "stepId":"s2", "nonce":"…", "action":"files.search",
  "args":{"name":"resume","ext":"pdf","modifiedWithinDays":7} }
{ "type":"result", "stepId":"s2", "ok":true, "data":{ "files":[{"ref":"f_91","size":120331}] } }
{ "type":"event", "kind":"download.finished", "data":{ "ref":"f_77" } }
{ "type":"heartbeat" }
```
Commands are idempotent by `stepId`, so a retry after reconnect never runs twice.

## 7. Flows
### 7.1 Pairing
1. Connector (installed, admin UAC) generates a keypair and requests a one-time code; tray shows QR.
2. Phone scans → `POST /pairing/claim`.
3. Tray shows "Allow this phone? Choose access level" → owner clicks **Allow**.
4. Backend binds PC ↔ user; connector opens its WebSocket authenticated by its device key.
Codes: single-use, ~2 min expiry, hashed at rest.

### 7.2 Safe request — "Send me my resume PDF"
Phone → backend → planner → `[files.search, files.send]` → policy: safe → relay to connector → connector re-checks, searches approved folders, uploads → backend logs → phone receives file.

### 7.3 Risky request — "Delete old installers"
Planner → `files.search` + `files.delete(f_FROMSEARCH)` (v0.1: exactly one file, the newest match; bulk delete later) → policy: **ask** → approval created (nonce, expiry) → push → phone shows the exact file name and folder → Approve → backend sends command with approval nonce → connector verifies nonce, moves to Recycle Bin → result → audit.

### 7.4 Watcher — "Tell me when the download finishes"
Watch rule stored → connector runs `FileSystemWatcher` → event → backend → push notification (phone app can be closed). Follow-up action (e.g. shutdown) still requires approval.

## 8. Connector internals
```
Network thread (WebSocket) ─▶ Command queue ─▶ Validator ─▶ Policy check ─▶ Action handler ─▶ Result
        ▲ heartbeat                              schema      access level    files/system/app      │
        └──────────────────────── results/events ◀───────────────────────────────────────────────┘
```
- Windows Service, auto-start at boot, auto-restart on failure.
- Reconnect with exponential backoff + jitter; heartbeats detect dead sockets.
- Idle: blocked threads, ~0–1% CPU, ~20–60 MB RAM.
- Per-task time limits; verify each step (file really moved) and report failures, never fail silently.

## 8b. Service + tray, and approvals (as built)
```
 Windows boot ─▶ Palmdeck.Service (SYSTEM, Session 0)  ◀── named pipe "palmdeck-agent" ──▶  Palmdeck.Tray (user session)
                 network · device key · file actions                                    icon · banner · STOP · pairing prompts
                 approval check · shutdown                                              lock · close-app (needs the desktop)

 risky command ─▶ backend makes a CARD (202) ─▶ phone Approve ─▶ backend signs token(pc, step, action, args, nonce, exp)
                 ─▶ connector verifies with the pinned server key + its own access level + protected list ─▶ executes
```

## 9. Action catalogue (v0.1)
| Action | Args | Risk |
|---|---|---|
| `files.search` | name, ext, days, folder | safe |
| `files.send` | fileRef | safe (approved folders) |
| `files.print` | one fileRef → default printer; documents and pictures only (pdf, txt, png, jpg, bmp, gif, docx) | ask |
| `files.delete` | fileRefs[] → Recycle Bin | ask |
| `app.close` | processName | ask |
| `system.lock` | — | ask |
| `system.shutdown` | delay | ask |
| `watch.download` | folder, timeout | safe |
Never-list: passwords/credential stores, disabling antivirus, other users' files, free-form shell.

## 10. Security architecture
See [SECURITY.md](SECURITY.md). Highlights: schema validation of AI output; approvals bound to action + nonce + expiry; approved folders and path-traversal checks in the connector; TLS everywhere; E2E encryption planned for file relay; append-only audit log; Stop button always available.

## 11. Deployment
Dev: WSL2 + Docker (Fastify + Postgres), Windows 11 VM for the connector, public link via vorp/Cloudflare tunnel.
Later: Oracle Always Free VM (24/7), Postgres managed or self-hosted, FCM for push.
Scaling path: stateless API nodes + Redis pub/sub so a command reaches the node holding the PC's socket; job queue for watchers/retries.

## 12. Failure modes
| Failure | Behaviour |
|---|---|
| PC offline | Task queued with TTL; phone told "PC offline" |
| Phone offline during approval | Approval waits until expiry, then auto-rejects |
| AI returns invalid/unknown action | Rejected before reaching connector |
| Connector crash | Service restarts; in-flight step marked failed, reported |
| Backend down | Connector backs off and reconnects; no local autonomous actions |

## 13. Observability
Structured logs, per-task trace id, metrics: pairing time, revoke latency, reconnect time, approval latency, action failure rate. Keep these numbers for interviews.

## 14. Roadmap
v0.1 core above → v0.2 print/scan/copy, clipboard, app scripting, access levels → v0.3 screen control + emergency stop → v1.0 security review, signed installer, Play Store.

## 15. Open questions
- End-to-end encryption design for file relay (key exchange at pairing)?
- Hosting for 24/7 backend (Oracle free VM vs own PC)?
- Which AI provider as default (Gemini free vs Groq vs local Ollama)?
- Backend language stays TypeScript, or share a protocol spec with C# via JSON Schema?
