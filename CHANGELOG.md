# Changelog

## v0.1.1 (pre-release), 2026-12-10

**Phone app look and feel**
- New look: light cream (#f6f2e7, dark buttons #272324, peach #f7e2cd for the chosen card), one sage accent (#b6c4aa) with clay orange (#a94a16, darkened for readable small text) as a small highlight, a sage status card in Chat, floating pill tab bar with icons, grouped rows with hairlines, round status marks, a progress ring and PC status strip in Chat, a coloured icon for each kind of action (shown in Chat, Approvals and History), skeleton placeholders while lists load, press feedback.
- Four tabs (Chat, Approvals, History, My PCs). Pair and AI are pages opened from My PCs, with a back arrow, a big headline, and the main button pinned at the bottom; AI providers are selectable cards.
- First-run help: a "Pair a PC" empty state and tap-to-use example requests in Chat. Plain empty states elsewhere.
- Clean chat bar: a white pill with the send button inside it. Chat scrolls to the newest request so its Approve, Reject and Run buttons are in view. Disconnected PCs no longer clutter My PCs. The "saved but cannot share" notice is inline text, not an alert.
- Type: system fonts, one type scale, button and tab text capped at 1.3x / 1.2x the user's font size.
- Web preview shows a phone frame (never used on a device).

**Backend**: the task list returns each task's first action (for the History icons); security headers on every response; `ORVIA_REGISTRATION=closed` to refuse new accounts.

**Fixed**: the Android keyboard covered the Chat box and setup fields; failed steps showed green; "Connect your AI" opened Chat (hidden tabs redirect); the AI and Pair screens could not scroll in a short window.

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
