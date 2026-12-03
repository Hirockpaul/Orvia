# Orvia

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
Design phase. Only the learning site exists. Target **v0.1** (2–3 months, solo): QR pairing + owner "Allow", file search/send, lock/shutdown/close app, approvals, push, "tell me when" watcher, AI planner (BYOK).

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
v0.1 core → v0.2 print/scan/copy, clipboard, app scripting → v0.3 screen control → v1.0 security review, signed installer, Play Store.

## License
TBD.
