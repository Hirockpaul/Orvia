# Changelog

## Unreleased
- **Chat:** the PC picker is one swipeable row with online PCs first; screen readers now hear which PC is chosen.
- **Saved commands:** save what you typed in Chat and tap it next time. Tapping only fills the message bar; Run and Approve are unchanged. Kept on the phone (up to 8), deleted on sign-out. Plan of what comes next: `docs/ROADMAP.md`.
- **Print from the phone** (first v0.2 feature): "print my resume" finds the file, shows an approval card with its name, and prints it on the PC's default printer. Documents and pictures only; programs, scripts and macro-capable files are refused by the PC. Needs standard access. Tested with a dry-run connector; **not yet tried on a real printer or a real Windows desktop**. An older connector answers "not supported".

## v0.1.3 (pre-release), 2026-12-11
- **Renamed to Palmdeck** (was Orvia): code, docs, installer, CI, env vars `PALMDECK_*`, `palmdeck://` links, Android package `app.palmdeck.phone`, connector projects. Old pairings and sessions must be redone. Postgres role and database names are unchanged on purpose.
- The CI Android APK is signed with the Palmdeck key (private repo secrets) so Google sign-in matches; CI checks the SHA-1.
- Google sign-in also works in the browser preview (Google's own button). Fixed two crashes/bugs found on the phone and in the browser (#24, #25).
- **Google sign-in** ("Continue with Google"): the server checks Google's signed token (signature, our client id, issuer, expiry, verified email) and links by email; it never creates an account on a closed server. Needs a real build (not Expo Go) and the Android OAuth client; the button is hidden otherwise. `/health` now reports `google: on|off`.

## v0.1.2 (pre-release), 2026-12-10
First version tested on a real Android phone (Expo Go) and with a real Windows laptop connector in dry-run mode. Still not a finished release: see "Not verified yet" in the release notes.

**Added**
- Clean chat bar: a white pill with the send button inside it.
- ESLint (`npm run lint`), clean and part of `test-all.sh`.
- `/health` reports whether sign-up is open; the sign-in screen hides "Create an account" on a closed server.
- Docs: `docs/PHONE_TEST.md` (phone test steps), `docs/NAME_CHECK.md` (the old name Orvia clashed with an existing product and trademark; the project is now Palmdeck).

**Fixed** (all found on a real phone or in browser tests; GitHub issues #19 to #22)
- The Android keyboard covered the Chat box and the setup fields (edge-to-edge ignores KeyboardAvoidingView; screens now pad by the real keyboard height and the tab bar hides while typing).
- Failed steps showed green instead of red.
- PC names were cut off at large font sizes; they wrap now.
- The two Stop buttons now have distinct names for screen readers; Allow and Deny name their request.
- The header back button on Pair and AI has a full 44pt target; the pinned bottom button clears the gesture bar.

**Checked on a real laptop (dry-run connector)**: pairing with a typed code, file search and send inside the approved folder, and a refusal for `win.ini` and a decoy file outside it.

## v0.1.1 (pre-release), 2026-12-10

**Phone app look and feel**
- New look: light cream (#f6f2e7, dark buttons #272324, peach #f7e2cd for the chosen card), one sage accent (#b6c4aa) with clay orange (#a94a16, darkened for readable small text) as a small highlight, a sage status card in Chat, floating pill tab bar with icons, grouped rows with hairlines, round status marks, a progress ring and PC status strip in Chat, a coloured icon for each kind of action (shown in Chat, Approvals and History), skeleton placeholders while lists load, press feedback.
- Four tabs (Chat, Approvals, History, My PCs). Pair and AI are pages opened from My PCs, with a back arrow, a big headline, and the main button pinned at the bottom; AI providers are selectable cards.
- First-run help: a "Pair a PC" empty state and tap-to-use example requests in Chat. Plain empty states elsewhere.
- Clean chat bar: a white pill with the send button inside it. Chat scrolls to the newest request so its Approve, Reject and Run buttons are in view. Disconnected PCs no longer clutter My PCs. The "saved but cannot share" notice is inline text, not an alert.
- Type: system fonts, one type scale, button and tab text capped at 1.3x / 1.2x the user's font size.
- Web preview shows a phone frame (never used on a device).

**Backend**: the task list returns each task's first action (for the History icons); security headers on every response; `PALMDECK_REGISTRATION=closed` to refuse new accounts.

**Fixed**: "Connect your AI" opened Chat (hidden tabs redirect); the AI and Pair screens could not scroll in a short window.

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
