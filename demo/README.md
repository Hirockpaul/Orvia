# Demo capture

`capture.ts` produces the README screenshots and the demo video in `demo/out/` (git-ignored; the committed copies are in `docs/`).

**Real:** the backend, Postgres (throwaway schema), the C# connector (dry-run, so lock/shutdown never touch this machine), pairing (code → claim → owner Allow), signed approvals, audit log, and the phone app's own code.
**Not real:** it is the app's *web build* in a phone-sized headless Chromium, not a phone and not Windows. The "AI" is a scripted stand-in that answers only the resume search; "lock my pc" and "shut down…" use the built-in rules and need no AI. Tab icons show as empty boxes because headless Chromium has no icon font.

```bash
(cd ../backend && npm run db:up)
(cd ../connector && dotnet build Palmdeck.Connector -c Release)
(cd ../app && npx expo export --platform web --output-dir /tmp/palmdeck-web)
export PATH=$HOME/.dotnet:$PATH
WEB_DIST=/tmp/palmdeck-web npx tsx capture.ts
```
Needs a Chromium from Playwright's cache (`CHROME=/path/to/chrome` to override). Re-encode for the README: `ffmpeg -i out/palmdeck-demo.webm -c:v libx264 -pix_fmt yuv420p -crf 28 ../docs/palmdeck-demo.mp4`.
