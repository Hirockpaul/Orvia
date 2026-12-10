# Step 0.4: validate the idea (20 conversations)

**Goal:** find out whether people really have this problem *before* investing more. *Done when:* 10 or more of 20 count as a **Yes** (defined below).
**Time:** 10 minutes each, in person or on a call. Talk to people who own a Windows PC *and* an Android phone. Not family cheering you on if you can avoid it.

## Ground rules
1. **Ask about the past, not the future.** "When did this last happen?" is data. "Would you use it?" is politeness.
2. **Don't pitch first.** Show the idea only in step 5, after they've told you their own story.
3. **Write down their exact words.** Don't summarise into your own words.
4. **Silence is fine.** Count to five before you fill it.
5. Don't defend the idea if they say no. Ask "what would make it useful?" and write it down.

## Script
1. **Context.** "Do you use a Windows PC? Do you leave it on at home or at work? Do you have an Android phone?"
2. **The problem, in their words.** "Tell me about the last time you needed something on your PC while you were away from it." *(a file, a download, locking it, shutting it down)*
   - What did you do? How long did it take? How did it feel?
   - What do you use today? (remote desktop apps, cloud drive, emailing yourself, calling someone, nothing)
3. **Frequency.** "How often does that happen? When was the last time?"
4. **Current fix.** "What's annoying about how you handle it now? Have you ever paid for or installed something for it? Which one, and why did you stop?"
5. **Show it** (30 s, the video `docs/palmdeck-demo.mp4`). "You type what you want; the PC does it; anything risky asks you to approve on the phone."
6. **Reaction.** "What's your first reaction? What worries you about it?" *(listen for trust: 'an AI controls my PC?')*
7. **Trust and control.** "What would you never want it to do? Would the approval step on your phone make you comfortable?"
8. **Commitment (the real test).** "If I had a working version next month, would you install it on your PC and try it for a week? Can I contact you then?" Take their contact only if they say yes.
9. **Price anchor (optional).** "Is this something you'd expect to be free, one-time paid, or monthly?"

## What counts as a Yes
All three, not just enthusiasm:
- they described a **specific recent** moment when they needed this (step 2/3), **and**
- the current fix **annoyed them** (step 4), **and**
- they **agreed to try it** and gave a way to reach them (step 8).

A friendly "cool idea!" with no recent story is a **No**. Write it down as a No.

> **Quick start:** keep `docs/VALIDATION_CHEATSHEET.md` open during calls (script, Yes rule, message templates). For the tally, copy `docs/validation-tally.csv` into a spreadsheet **outside this repo** (it will hold real people's details).

## Tally sheet (copy one row per person)
| # | Who (role, no full name needed) | Windows + Android? | Last time it happened | Current fix | Annoyed? | Trust worry (their words) | Will try (contact given)? | **Yes / No** | Price expectation |
|---|---|---|---|---|---|---|---|---|---|
| 1 | | | | | | | | | |
| 2 | | | | | | | | | |
| 3 | | | | | | | | | |
| 4 | | | | | | | | | |
| 5 | | | | | | | | | |
| 6 | | | | | | | | | |
| 7 | | | | | | | | | |
| 8 | | | | | | | | | |
| 9 | | | | | | | | | |
| 10 | | | | | | | | | |
| 11 | | | | | | | | | |
| 12 | | | | | | | | | |
| 13 | | | | | | | | | |
| 14 | | | | | | | | | |
| 15 | | | | | | | | | |
| 16 | | | | | | | | | |
| 17 | | | | | | | | | |
| 18 | | | | | | | | | |
| 19 | | | | | | | | | |
| 20 | | | | | | | | | |

**Total Yes: ___ / 20.**

## After 20 conversations
- **10+ Yes:** go on (Windows VM run, real phone run, then a private beta with the people who gave contacts).
- **4–9 Yes:** look at which *kind* of person said Yes (what did they have in common?). Narrow the first version to them.
- **0–3 Yes:** don't build more. Look at the most common current fix and the most common trust worry. The idea may need to change.
- Either way, write 5 lines on what surprised you, and put the answers where you can reuse them (README "Who it's for", interview stories).

## Privacy
Keep names and contacts in a private place, not in this repo. Only the aggregated numbers and quotes without names belong in `WORKFLOW.md`.
