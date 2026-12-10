# Interview stories (step 6.5)

Three stories, each **problem → fix → number**. Every number below comes from this repo (tests, `backend/scripts/measure.ts`, WORKFLOW.md 6.1/6.2) and every one has a test or a script you can re-run. Say the caveat out loud: it is what makes the story believable.

Open with the one-liner: *"Palmdeck lets you tell your phone a goal; an AI turns it into named, validated actions; a Windows connector runs them, and risky ones need approval on the phone."*

---

## 1. "I revoked a PC and it stayed controllable for 15 seconds"
- **Situation.** Revoke = the owner's emergency brake. While measuring real processes (not mocks) I timed *Revoke pressed → PC disconnected*.
- **Problem.** The server only looked at the socket on the next heartbeat, so a revoked PC stayed connected up to **15 s**.
- **Fix.** Revoke now closes the live connection immediately and the connector stops without retrying (`SessionTests`, `measure.ts`).
- **Number.** **15 s → 48 ms median** (57 ms worst of 10 runs). Target was under 1 s.
- **Caveat to say.** One laptop over loopback; real networks add round trips, Windows is unmeasured, and a silent Wi-Fi drop is still heartbeat-bound (~37 s).
- **What it shows.** I measure before I claim; a security control that only works "eventually" is not a control.

## 2. "Eleven routes had no rate limit, and I had no way to notice"
- **Situation.** I wrote an attack suite (`backend/test/security.test.ts`, 26 tests, plus `AttackTests.cs`) instead of just trusting my own design.
- **Problem.** **11 routes** (file download, revoke, task/approval/PC lists, audit, `/me`, AI-settings reads) and the connector WebSocket upgrade had no limit. Also limits were per IP, and mobile carriers put many phones behind one IP.
- **Fix.** Limits on every route; signed-in routes limit per *user*; a test **scans the source for every route** and fails if one (except `/health`) does not answer a flood with 429, so a future route cannot slip through. A trusted-proxy option (`PALMDECK_TRUST_PROXY`, default 0) stops clients choosing their own address with `X-Forwarded-For`.
- **Number.** **11 unprotected routes → 0**, enforced by a test that fails when a new route has none. Mutation-checked: removing each fix makes its test fail.
- **Caveat to say.** The replay cache is per server process (several servers would need a shared store); Windows-only path tricks are tested on syntax only.
- **What it shows.** Turn a one-time audit into a rule the build enforces.

## 3. "Pairing worked in the test and failed for a real person"
- **Situation.** My automated pairing test scanned instantly. Measuring a person who takes their time (claim the code 25 s late) exposed it.
- **Problem.** The PC's status poll hit its own rate limit, so pairing **failed after about 20 s**, and a server refusal showed a raw stack trace instead of a message.
- **Fix.** Limit raised for that poll, the connector polls every second and retries, errors print a plain sentence; a test claims 25 s late and must succeed.
- **Number.** Pairing now survives a **25 s** slow scan (test in `security.test.ts`); normal pairing is **1.15 s median** from code shown to PC online, excluding human time.
- **Caveat to say.** Raising a limit must not weaken the single-use, expiring code: those rules are unchanged and still tested (replayed or expired codes are rejected).
- **What it shows.** Tests built from my own happy path miss what humans do; a loosened limit needs a test proving the security property survives.

---

## Bonus (use if asked "what did running it for real teach you?")
Recording the demo (step 6.4) ran the phone app's web build for the first time. **It could not sign in:** `new ApiClient` kept `fetch` in a field and called it as `this.f(...)`; browsers throw "Illegal invocation" there, React Native does not. One-line fix plus a regression test (mutation-checked: the test fails without the fix). Lesson: typechecks and logic tests passed for weeks while the thing had never really run. **Honest status:** the app has still never run on a phone, and the Windows service/tray never on Windows.

## If they push back
- *"Is this production?"* No: v0.1, tested on Linux; Windows and a real phone are the next verification steps, listed in WORKFLOW.md.
- *"Why can't the AI just run commands?"* Hard rule 1: only a fixed list of named, schema-validated actions, each with a risk level, checked in the backend *and* again in the connector (which does not trust the backend).
