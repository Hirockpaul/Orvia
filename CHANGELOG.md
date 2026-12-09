# Changelog

## v0.1.0 (pre-release), 2026-12-09
First complete version of the v0.1 scope.

**Added**
- Backend: login with rotating refresh tokens, typed action schemas with a risk level on every action, policy engine, append-only audit log, single-use QR pairing with owner Allow, connector WebSocket (PC connects outward), approvals signed by the server, file transfer, push (FCM), task executor with Stop, bring-your-own AI (Gemini, Groq, OpenRouter, OpenAI, Claude, any OpenAI-compatible API), account deletion.
- PC connector (C#): device keys, approved folders, path-traversal and link checks, search and send, lock, shut down, close app, Recycle Bin delete, download watcher, Windows Service and tray, installer package with hash checks.
- Phone app (Expo): login, chat with plan view, approvals, history, a red Stop bar, My PCs, pairing, AI setup, delete my account.
- Security tests, measurements, server deploy kit, Android build config, CI (Linux, Windows installer and service, connector tests on Windows, APK build).

**Fixed during final checks**
- A retired Groq model made every AI call fail with a bare error; the preset is updated and errors now say what is wrong.
- The phone now checks every received file's SHA-256.
- Tasks left "running" by a server restart are marked failed.
- Dependency advisories are checked by `test-all.sh`.

**Known limits** (see SECURITY.md): not run on a real phone or a real Windows desktop; unsigned installer; no push without Firebase; the server can read users' AI keys; approvals are signed by the backend.
