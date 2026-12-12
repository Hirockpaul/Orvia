# Palmdeck

[![CI](https://github.com/Hirockpaul/Palmdeck/actions/workflows/ci.yml/badge.svg)](https://github.com/Hirockpaul/Palmdeck/actions/workflows/ci.yml)

> **Your phone is the remote. AI is the hands.**
> Tell your phone what you want → the AI does it on your PC → it asks before anything risky → it tells you when it's done.

*Working name. Check Play Store, GitHub, domains and ipindia.gov.in before launch.*

## What it is
An Android app plus a Windows PC connector. Instead of mirroring your screen, you send a **goal** ("send me my resume PDF"). An AI turns it into a short list of **named, validated actions**; the connector runs them.

| Level | Examples | Behaviour |
|---|---|---|
| 🟢 Safe | search files, read status | runs automatically |
| 🟡 Ask first | delete, shutdown, close app | Approve / Reject on phone |
| 🔴 Never | passwords, disable antivirus | blocked |

Core features: **tell the goal**, **approve from phone**, **tell me when it's done**.

## Status
**v0.1.0 (pre-release).** Everything below is built and tested (379 backend, 257 connector and 120 app tests, an end-to-end run with the real backend and the real C# connector, and a real Windows CI runner for the installer, service and connector tests):

- QR pairing with a single-use code and an owner "Allow" on the PC; device keys made on the PC
- find and send files (approved folders only, path traversal and links refused), "tell me when a download finishes"
- lock, shut down, close an app, move one file to the Recycle Bin, all behind approval on the phone
- AI planner with your own key (Gemini, Groq, OpenRouter, OpenAI, Claude or any OpenAI-compatible API); the AI can only pick from a fixed list of actions
- approvals, push, history, a Stop button, an audit log, account deletion

**Verified for real:** a real AI call (Groq) planning "send me my resume", and your real file delivered byte-for-byte (SHA-256 checked) from an approved folder, through the real backend and connector on Linux.

**Not yet verified (be honest with yourself before trusting it):** the app on a real phone and the camera QR scan; push (needs Firebase); the Windows tray UI, a real pairing and real lock/shutdown on a desktop; the installer is unsigned. System actions are dry-run on non-Windows. Details and the list of known gaps: [SECURITY.md](SECURITY.md), [WORKFLOW.md](WORKFLOW.md).

**Try it:** `./test-all.sh` runs everything (needs Docker and the .NET 8 SDK). Dev server: `cd backend && npm run db:up && npm run migrate && npm run dev`. Android build: [app/BUILD.md](app/BUILD.md). Windows install: [deploy/windows/README.md](deploy/windows/README.md). Server deploy: [deploy/server/README.md](deploy/server/README.md).

**Contributing:** fork, branch, open a pull request to `main`. Read [AGENTS.md](AGENTS.md) first: the hard safety rules (no free-form command execution, risk level on every action, permissions checked twice) are not negotiable.

## See it
A 32-second run of the real flow: sign in → "find my resume" → plan → results → "lock my pc" needs **Approve** → "shut down in 10 minutes" → **Reject** → History. [Watch the video](docs/palmdeck-demo.mp4).

| Plan + results | Approval asked | History |
|---|---|---|
| <img src="docs/screenshots/04-search-result.png" width="220"> | <img src="docs/screenshots/05-approval-asked.png" width="220"> | <img src="docs/screenshots/08-history.png" width="220"> |

All eight screens are in [`docs/screenshots/`](docs/screenshots/). **Honest labels:** these are the app's *web build* in a phone-sized browser window, not a phone; the PC is the real connector in dry-run on Linux, not Windows; the AI is a scripted stand-in. Details and how to re-record: [demo/README.md](demo/README.md). Interview stories: [INTERVIEW.md](INTERVIEW.md).

## Measured numbers
Real backend + real connector + real database, driven through the same HTTP calls the phone uses (`backend/scripts/measure.ts`, 10 trials each, system actions in dry-run). The server's production rate limits were left on.

| Moment | Median | Worst of 10 | What it covers |
|---|---|---|---|
| Pairing: code shown on the PC | 0.29 s | 0.60 s | process start → code on screen |
| Pairing: code scanned → PC asks "Allow?" | 1.0 s | 1.1 s | the PC checks once a second |
| Pairing: code shown → PC online | 1.15 s | 1.4 s | **excluding the time a person takes** to scan and press Allow |
| **Revoke** → PC disconnected | **48 ms** | 57 ms | from pressing Revoke to the connector stopping (target was < 1 s) |
| Server vanishes → PC notices | 32 ms | 74 ms | loopback; see caveats |
| Server back after a 1 s outage → PC online again | 1.5 s | 5.0 s | random retry delay (see below) |
| Server back after a 5 s outage → PC online again | 2.4 s | 11.7 s | random retry delay |
| Command round trip (file search) | 16 ms | 21 ms | phone → server → PC → server → phone |

**Reading these honestly**
- Everything ran on one laptop over loopback (AMD Ryzen 7 4800H, WSL2, Linux, dry-run connector). Real networks add round trips, and Windows timings are unmeasured. Treat the numbers as "the software's own cost".
- The reconnect spread is deliberate: the PC waits a random time (up to 1 s, then 2 s, 4 s … capped at 60 s) so many PCs don't hammer a restarted server together. The delay only resets after a connection that lasted 30 s.
- A silent drop (Wi-Fi gone, no close frame) is not measured: that is caught by the 15 s heartbeat, so expect up to ~37 s.
- **Measuring found three real bugs, all fixed and tested:** a revoked PC stayed connected for up to 15 s (it only looked at the socket on the next heartbeat; now 48 ms); pairing crashed if a person took more than ~20 s to scan (the status check was rate-limited too tightly); and a server refusal showed a raw stack trace instead of a message.

Re-run: `cd connector && dotnet build Palmdeck.Connector -c Release`, then `cd backend && npx tsx scripts/measure.ts 10` (needs Postgres from `npm run db:up`; takes about 6 minutes).

## Stack
React Native + Expo · Node.js + Fastify · PostgreSQL · Gemini/Groq/Ollama · Firebase FCM · C# .NET Windows Service · Cloudflare/vorp tunnel for dev.

## Repository
| Path | Purpose |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | components, flows, protocols, data model |
| [SECURITY.md](SECURITY.md) | threat model and controls |
| [AGENTS.md](AGENTS.md) | rules for AI coding agents |
| `site/` | static learning and interview guide |

## Run the learning site
```bash
cd site
python3 -m http.server 8099 --bind 127.0.0.1
```
Open http://localhost:8099. Public link (dev): https://hirock.themidst.xyz via
```bash
~/.local/bin/vorp --upstream http://127.0.0.1:8099 --subdomain hirock
```

## Principles
1. No free-form shell. Only a fixed list of named actions with schemas.
2. Permissions are checked in the backend **and** the connector.
3. The PC connects outbound. No open inbound ports.
4. Pairing needs a one-time QR **and** "Allow" on the PC.
5. Keep v0.1 small and finish it.

## Roadmap
v0.1 core → v0.2 print (done, not yet tried on a real printer), scan/copy, clipboard, app scripting → v0.3 screen control → v1.0 security review, signed installer, Play Store.

## License
Not chosen yet. Until the owner adds a LICENSE file, all rights are reserved: you may read the code, but it is not licensed for reuse. Contributors: by opening a pull request you agree the owner may license your contribution under the license they choose.
