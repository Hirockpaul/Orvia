# AGENTS.md — Palmdeck

Guidance for AI coding agents working in this repo.

## What Palmdeck is
"Your phone is the remote. AI is the hands." An Android app sends a plain-language goal; an AI planner turns it into **named, validated actions**; a Windows PC connector runs them. Risky actions need approval on the phone.

Parts: phone app (React Native + Expo, TypeScript) · backend (Node.js + Fastify, PostgreSQL) · PC connector (C# .NET Windows Service + tray app) · AI (Gemini/Groq/Ollama, BYOK) · push (Firebase FCM).

## Current state
- `site/`: static learning site. `backend/`: Fastify + Postgres (auth, action schemas, policy, audit, pairing, connector WebSocket). `connector/`: C# — `Palmdeck.Connector` (core + dev console), `Palmdeck.Service` (Windows Service host), `Palmdeck.Tray` (WinForms tray, Windows only), xunit tests. Phone app (`app/`, Expo SDK 58, TypeScript) has login, chat, approvals, history, My PCs, pairing and Connect-your-AI; it has run in the browser preview against the real backend and connector, but never on a device/emulator. One real AI call (Groq) and a real-file transfer have been verified end to end on Linux. The Windows installer + service run for real in CI on a Windows runner (tests/windows-integration.ps1); the tray UI, QR window, real pairing and lock/shutdown are NOT yet tried on a real desktop (see deploy/windows/README.md). See WORKFLOW.md for progress.
- Device auth: ECDSA P-256 keys made on the PC; the phone alone can never complete a pairing. No shared dev key exists.
- App: use `npx expo install <pkg>` (not npm add); routes in `app/src/app/`; see `app/AGENTS.md`.
- .NET SDK lives in `~/.dotnet` (add it to PATH). Palmdeck Postgres is on port 5433; RetailPulse owns 5432/3000/8080.
- Scope is **v0.1** only: QR pairing + owner "Allow" on the PC, file search/send, lock/shutdown/close app, approvals, push, "tell me when" watcher, AI planner. From v0.2, **print** (`files.print`, approval needed) is in; scan and clipboard are not yet. Do not add screen control, MCP, iOS or browser control.

## Hard rules (never break)
1. **No free-form command execution.** No `terminal.execute(string)`. The AI may only call a fixed list of named actions (`files.search`, `files.send`, `files.delete`, `files.print`, `app.close`, `system.lock`, `system.shutdown`, `watch.download`, …), each with a typed schema (zod on the backend, equivalent validation in C#).
2. **Every action has a risk level:** safe (auto) / ask (phone approval) / never (blocked). New actions must declare one.
3. **Check permissions twice:** backend policy AND connector. The connector must not trust the backend.
4. **Enforce approved folders and block path traversal:** resolve real paths before use.
5. **File contents are untrusted.** They must never become instructions to the AI. Build approval cards from validated action args, not AI-written text.
6. **Delete = Recycle Bin**, never permanent. Edits save as new files.
7. **The PC connects outbound** (WebSocket). No inbound ports.
8. **Pairing:** single-use, expiring QR + explicit "Allow" on the PC. Reused or expired codes are rejected.
9. Every plan, approval and result goes to the audit log. Keep a working Stop button path.

## Secrets and privacy
- Never commit tokens, API keys, `.env` files or the vorp token (`~/.config/vorp`). Never print them.
- Don't send user file contents to AI providers unless the action requires it and the user approved.

## Conventions
- TypeScript strict mode for app and backend; C# nullable enabled for the connector.
- Validate all external input (AI output, WebSocket messages, HTTP bodies) against schemas.
- Prefer small, tested steps. Add tests for permission checks, path traversal and pairing replay.
- Keep dependencies minimal; prefer free/open-source tools.

## Running the learning site
```bash
cd site && python3 -m http.server 8099 --bind 127.0.0.1
```
Public link: `https://hirock.themidst.xyz` via vorp:
```bash
~/.local/bin/vorp --upstream http://127.0.0.1:8099 --subdomain hirock
```
- Port 8080 is used by another project (RetailPulse) — don't use it.
- Only one process may hold the `hirock` subdomain; stop any other holder first and clean up after.
- `pkill -f` patterns can kill your own shell; match carefully or use PIDs.

## Testing
Run everything: `./test-all.sh` (needs Docker + .NET SDK). Risky actions are DRY-RUN on non-Windows, so tests/dev never lock or shut down the machine.
When killing test processes, never `pkill -f`/`pgrep -f` with a pattern that also appears in your own command text (it kills your shell). Match `/proc/<pid>/cmdline` of `pgrep -x dotnet` instead.

Test the connector in a Windows VM (snapshot "clean"), not on the developer's real PC. Use dummy files.

## When unsure
Prefer the safer option, ask the user, and keep v0.1 small.
