# Privacy policy: DRAFT (not legal advice; have it reviewed before you publish it)

*Last updated: [date]. Operator: [your name / company], contact: [email].*

Palmdeck lets you control your own Windows PC from your phone. This policy explains what data the **Palmdeck app**, the **Palmdeck server** and the **PC connector** handle.

## What we collect and why
| Data | Why | Where it lives |
|---|---|---|
| Email address and password | your account (the password is stored only as a salted hash) | server database |
| The goals you type ("send me my resume") | to plan actions on your PC | server database (task history) |
| Names of files the connector finds, and **files you ask to send** | to show results and to deliver a file to your phone | file contents pass through the server only for the transfer and are deleted when it expires; names stay in history |
| Which actions ran, approvals, and results | your audit log and history | server database |
| Phone push token | to notify you of approvals and finished downloads | server database; removed when you sign out |
| Your AI provider key (if you connect one) | to ask *your* AI provider to plan actions | server database, encrypted at rest; never shown again |
| Technical data (IP address, time) | security and abuse protection (rate limits) | server logs |

## What goes to your AI provider
Only the goal text you type is sent to the AI provider you choose. **File contents are never sent to the AI**; the AI cannot read your files. Your provider's own policy applies to what they receive.

## What we do not do
We do not sell data, show ads, or use your data to train models. The app does not record audio or video and does not read your contacts, location or other apps. The camera is used only to scan the pairing QR code on your PC.

## Your control
- Every risky action needs your approval on your phone. The **Stop** button cancels what is waiting or running.
- You can revoke a PC at any time; it disconnects immediately.
- **Delete your data:** in the app, open **My PCs → Delete my account** and type your password. Your account, PCs, history, approvals, waiting files, push token and AI key are deleted at once and your PCs are disconnected. The security log keeps only the time and type of past events, with your identity and details removed. [Also give an email for people who can no longer sign in.]

## Security
Connections use HTTPS. Your PC connects outward to the server (no open ports). Approvals are signed and checked again on your PC. No system is perfectly secure; tell us if you find a problem at [security email].

## Retention
[Decide and state: e.g. task history kept 90 days, audit log 1 year, transfers deleted at expiry (minutes).] *(The code deletes expired transfers; it does not yet delete old history automatically.)*

## Children
Palmdeck is not for children under [13/16 depending on your region].

## Changes and contact
We will post changes here. Contact: [email].

---
**Before publishing, decide and fill in every [bracket].** Items marked in italics are gaps in the product that the policy must not hide. If you serve users in India, check the DPDP Act 2023 duties (consent, purpose limitation, deletion on request); in the EU/UK, GDPR (lawful basis, data subject rights, a processor agreement with your host).
