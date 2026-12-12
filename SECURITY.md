# Security — Palmdeck

Palmdeck lets a phone ask an AI to act on a PC. Security is the core of the product, not an add-on.

## Reporting a vulnerability
Please **do not open a public issue** for a security problem. Use GitHub's private reporting: the **Security** tab of the repo, then **Report a vulnerability**. Include what you found, how to reproduce it, and what it affects. This is a one-person project; I aim to acknowledge a report within 7 days. Good-faith research on your own installation is welcome; do not test against other people's servers or PCs.

**Repo protections on:** secret scanning with push protection (a push that contains a recognised key is blocked), Dependabot alerts and security updates, CodeQL code scanning (JavaScript/TypeScript and C#), private vulnerability reporting. CI uses a read-only token, runs on `pull_request` (never `pull_request_target`) and uses no secrets, so a pull request from a fork cannot reach anything sensitive.

## Assets to protect
- The user's files and PC (what the connector can touch)
- Device keys, session tokens, AI provider keys (BYOK)
- Files in transit (phone ⇄ backend ⇄ PC), e.g. Aadhaar/PAN copies
- Audit log integrity

## Trust boundaries
Phone ⇄ Backend ⇄ Connector ⇄ Windows. The AI model is **untrusted output**. File contents are **untrusted input**. The backend is **not** fully trusted by the connector.

## Threats and controls (STRIDE-style)
| Threat | Control |
|---|---|
| Takeover by pairing a PC without consent | Single-use expiring QR + explicit "Allow" on the PC screen; bound to the generating device |
| QR/token replay | Short expiry, one-time use, nonce; reused codes rejected and logged |
| AI runs dangerous commands (hallucination / prompt injection) | No free-form shell; closed list of named actions; schema validation of every AI step; risk level per action |
| Prompt injection via file contents | File text never treated as instructions; approval cards built from validated args, not AI prose |
| Path traversal (`..\..\Windows`) | Resolve real path, enforce approved folders in the connector, block symlink escapes |
| Compromised backend sends bad commands | Connector re-checks permission, access level and approved folders independently |
| Eavesdropping | TLS everywhere; plan for end-to-end encryption of files; short-lived relay storage |
| Stolen phone | Biometric/app lock, remote revoke (<1 s target; measured 48 ms median to the PC on loopback), approvals expire |
| Approval fatigue / spoofing | Approval bound to one action + nonce, shows exact args (count, size, path), expires |
| Privilege abuse on PC | Service runs with least privilege; admin only in Full mode; never-list (passwords, AV, other users' files) |
| Data loss | Delete → Recycle Bin; edits saved as new files; Stop button on phone and PC |
| Denial of service / runaway tasks | Rate limits, per-task time limits, queue caps |
| Repudiation | Append-only audit log of plan, approval, result |
| Fake installer / AV flags | Code-sign the connector and publish hashes |

## Implemented controls (status after step 2.6)
| Control | Where | Verified by |
|---|---|---|
| Approval tokens: ECDSA-signed over PC + step + action + exact args + one-time nonce + expiry (2 min); the PC verifies with the server key pinned at pairing; nonces persist across restarts | `backend/src/approvals.ts`, `connector/.../ApprovalVerifier.cs` | backend + connector tests, mutation-checked |
| Google sign-in: the server verifies Google's ID token itself (RS256 signature against Google's published keys, issuer, **audience = our own client id**, expiry, `email_verified`), links only to an existing account by that verified email, and creates one only while sign-up is open; the phone's token is never trusted; `alg:none`, other apps' tokens, expired and unverified-email tokens are refused | `backend/src/google.ts`, `routes/auth.ts` | `test/google.test.ts` |
| Printing: one file from a search, approval on the phone, standard access or higher; the PC accepts only documents and pictures (no programs, scripts, shortcuts, or macro-capable `.doc`/`.rtf`/`.docm`), re-checks approved folder, links and sensitive names before AND after the approval; runs in the user's session via the tray, with no command string | `CommandRouter.cs`, `PrintableTypes.cs` | `PrintTests.cs`, `e2e.ts` |
| Approval cards are built from validated args only | `describeStep` | tests |
| Connector re-validates every command and enforces its own access level | `CommandRouter.cs` | tests |
| Protected processes (explorer, lsass, antivirus, Palmdeck itself...) can never be closed, even if approved | `ProtectedProcesses` | tests |
| File guard: symlink-resolved path check on a folder boundary, opaque refs (no paths on the wire), never-send list | `PathGuard`, `SensitiveFiles`, `RefTable` | tests incl. symlink/`..`/look-alike folder |
| Emergency STOP: refuses everything, cancels running commands, survives restart; undelivered Stop is reported, never silent | `ControlState`, `AgentClient` | tests |
| Pairing consent only via the tray/PC; no tray = deny | `AgentServer.AskAllowAsync` | tests |
| Local pipe: bounded line size, garbage ignored, one tray at a time; Windows ACL = SYSTEM + Administrators + interactive users | `AgentServer` | Linux tests; **ACL not yet tested on Windows** |
| Download watcher: approved folders only, sensitive files never announced, event carries an opaque ref (never a path), one event per watch, cancelled by STOP; backend validates events strictly and audits them | `DownloadWatcher`, `routes/connector.ts` | tests + real run |
| AI adapter: key from env only, sent in a header (never URL), errors are bare codes (no provider body/key), 20 s timeout, redirects refused, input/output size caps, no tools given to the model | `backend/src/ai/gemini.ts` | tests (fake fetch) |
| AI plans: strict zod validation (unknown action / extra key / bad arg rejected), AI free text never echoed or shown, cards from validated args, policy + access level apply to AI plans exactly like manual ones, AI-invented file ids rejected | `ai/planner.ts`, `routes/plan.ts` | tests (fake AI) |
| Cheap path: whole-sentence exact matches only (negations, extra words, lookalike characters fall through to the AI), known-app map (no guessed process names), same strict schema + policy as AI plans, bare "shut down" never instant | `ai/quick.ts` | tests |
| Prompt injection: the AI sees only the fixed prompt + the owner's goal (file names/contents/results never reach it; a test fails if any other code calls the AI); a tricked model's output is still schema-validated, level-checked and approval-gated; protected processes are denied at plan time (list kept identical to the connector's by a parity test) | `ai/planner.ts`, `policy.ts` | `injection.test.ts` (simulated tricked model) |
| Push: notifications carry only validated approval cards or generic text (never file names/paths/contents, since Google sees them), data payload is ids only; dead tokens pruned; a push failure never breaks a request; FCM errors/bodies ignored; service-account key stays outside the repo (gitignored) | `push/` | tests (fake FCM) |
| Task executor: every step re-checked against policy when it runs (downgrade/revoke after planning is honoured); only one `run` wins; risky steps wait for a signed approval; Stop cancels and kills waiting approvals (a command already on the PC still finishes); AI never sees file ids (placeholder `f_FROMSEARCH` only, only right after a search; the PC's real ref is substituted by the server) | `executor.ts` | tests, mutation-checked |
| In-app AI keys: encrypted at rest (AES-256-GCM, bound to the user id, master key from AI_KEY_ENCRYPTION_KEY or derived from JWT_SECRET), never returned (last 4 chars only), never logged/audited; user-chosen base URLs must be public https and are re-checked at connect time (private/loopback/link-local/metadata addresses blocked, no redirects, 1 MB cap); one user's key is never used for another | `ai/keybox.ts`, `ai/ssrf.ts`, `routes/ai.ts` | tests incl. SSRF + row-copy |
| Phone sessions: 15-min access token + single-use rotating refresh token (hash only in DB); replaying a used token revokes the whole session family; logout revokes it; app keeps tokens in SecureStore (this device only, not while locked); one shared refresh at a time; redirects never followed with credentials; server address must be https (plain http only for dev/LAN hosts); the AI key is cleared from app memory right after sending | `routes/auth.ts`, `app/src/api/` | backend + app tests |
| QR pairing (phone side): a scanned QR is untrusted input: only `palmdeck://pair?code&server`, nothing extra, 8-char code from the server alphabet; link's server must equal the signed-in server; explicit "are you at your own PC?" confirmation before claiming; claim alone grants nothing (the owner still presses Allow on the PC); link built by the PC carries scheme+host+port only (credentials dropped) | `app/src/pairing/`, `Host/PairingLink.cs` | tests, mutation-checked |
| Chat screen: step text is built only from validated action names/args (never AI or file text); server error text is never shown (only fixed reason words); received file names are sanitised before saving (no paths, no leading dot, unique name, private cache); downloads capped at 25 MB; denied plans explain why and have no Run button | `app/src/chat/`, `api/errors.ts` | app tests + contract test |
| Remote plain `http`/`ws` refused by the connector | `Protocol.RequireSecure` | tests |
| Installer refuses a package whose files differ from `SHA256SUMS` (changed, missing or extra files), refuses unsigned programs with `-RequireSigned`, and refuses plain-http backends other than localhost; the packaged programs are timestamp-signed in release builds | `deploy/windows/install.ps1`, `lib.ps1`, `sign.ps1` | helper tests (mutation-checked) in the PowerShell container; **the installer itself is untested until the Windows VM run** |
| Rate limits on every route except `/health` (a test scans the source for routes, so new ones can't be forgotten); signed-in routes counted per user, others per address; X-Forwarded-For ignored unless `PALMDECK_TRUST_PROXY=<hops>` is set | `limits.ts`, all routes | `security.test.ts`, mutation-checked |
| Connector socket: attempts throttled before any database work; a used handshake signature cannot be reused; more than 100 messages per 10 s closes the socket (4429) | `routes/connector.ts` | `security.test.ts`, mutation-checked |
| Cross-user access: another user's task/approval/PC/file id answers exactly like an id that doesn't exist | all `user_id`-scoped queries | `security.test.ts` |
| Account deletion: password required again; every row the account owns is removed; its audit entries keep only time + event (the trigger allows only that change, only for that account) | `routes/account.ts`, migration 010 | `account.test.ts`, `app-contract.test.ts`, mutation-checked |
| Every response carries nosniff, no-referrer, no-store, a deny-all CSP and same-origin resource policy (the proxy adds HSTS); a route that sets its own value keeps it | `app.ts` onSend hook | `headers.test.ts`, mutation-checked |
| Sign-up can be closed (`PALMDECK_REGISTRATION=closed`) so a private server accepts no new accounts; production start warns while it is open | `routes/auth.ts`, `config.ts` | `auth.test.ts`, `config.test.ts`, mutation-checked |
| Forged tokens (alg none, wrong secret, expired, edited user, refresh token as access token) refused | `@fastify/jwt` config | `security.test.ts` |

**Known gaps (be honest in interviews):** behind a proxy you must set `PALMDECK_TRUST_PROXY` or every user shares one rate-limit address; hard links are refused on Windows only (Linux/macOS dev connectors do not check); the phone app has never run on a real device; no certificate pinning; no app lock/biometrics yet; the server can read users' AI keys (it makes the AI calls), so a fully compromised server could use them; a user's goal text goes to the AI provider they chose; approvals are signed by the *backend*, so a fully compromised backend could still mint them (phone-signed approvals would fix that); files sit in Postgres up to 1 h, not end-to-end encrypted (the app now re-checks each download's SHA-256, which catches a changed file but not a server that also changes the hash); a task that was mid-step when the server restarted is marked failed, never resumed (resuming could repeat a send or delete), and with several servers this sweep must be turned off (`PALMDECK_MULTI_INSTANCE=1`); `npm audit` reports one moderate advisory (minimatch, inside Expo's build-time fingerprint tool, not in the phone app; Expo itself pins that version, so it is accepted and anything high or worse fails `test-all.sh`); service runs as LocalSystem; any process running as the logged-in user can use the local pipe; the tray UI, a real pairing and real lock/shutdown on a desktop are still unverified (the installer, service, pipe and Recycle Bin are tested on a Windows CI runner).

**Open sign-up (default):** anyone can register and the register route answers 409 for a known email, so emails can be probed (rate-limited per address). A private server should set `PALMDECK_REGISTRATION=closed` after creating its accounts. No email verification and no per-account lockout (the login limit is per address, so a spread-out guessing attack is slowed by the 32 MB scrypt cost, not stopped); both are worth adding before a public launch. GitHub Actions are pinned by version tag, not by commit hash.

**Fixed since the first list:** the handshake-replay cache is in Postgres (holds across servers); hard links inside an approved folder are refused on Windows; dependency advisories are checked on every `test-all.sh` run.

## Access levels (v0.1, as enforced in `backend/src/policy.ts` and again on the PC)
| Level | Can use | Needs phone approval |
|---|---|---|
| Basic | find files, send a file, "tell me when a download finishes" | no (safe, read-only) |
| Standard | Basic + move one file to the Recycle Bin, close an app, lock, shut down | yes, every time |
| Full | same as Standard in v0.1 (reserved for v0.2 scan/clipboard) | yes, every time |

There is no terminal, script, screen-control or browser action at any level, and the AI can only pick from this fixed list. Approval is never skipped for a risky action, even at Full. A visible "AI is controlling this PC" banner is shown on the PC while a task runs.

## Secrets rules
- Never commit tokens, `.env`, API keys, or the vorp token.
- Store device keys in protected storage (Windows DPAPI); store provider keys encrypted.
- Don't log secrets or full file contents.
- Don't send file contents to AI providers unless an approved action requires it. Free AI tiers may retain prompts.

## Secure development checklist
- [x] Validate all input (HTTP, WebSocket, AI output) with schemas (zod on the backend, typed checks in the connector; unknown fields are refused)
- [x] Tests: pairing replay, expired QR, path traversal, symlink escape, unknown action, over-limit args (step 6.1)
- [x] Dependency audit (`npm audit`, `dotnet list package --vulnerable`): in `test-all.sh`, fails on high or worse
- [x] Rate limiting and auth on every endpoint (step 6.1; enforced by a test)
- [ ] Security review against OWASP Top 10 and OWASP Top 10 for LLM Apps before v1.0
- [ ] Signed installer before public distribution (scripts + plan ready in step 6.3; needs a certificate and the Windows VM run)
- [ ] Test connector only in a Windows VM with dummy files

## Privacy
Handling identity documents falls under India's DPDP Act 2023. Collect the minimum, delete when done, and only claim "auto-deleted after print" for steps you can verify (spooler cleanup, temp files).

## Public site note
The learning site (`site/`) is static study notes served through a vorp tunnel. It contains no secrets or user data.
