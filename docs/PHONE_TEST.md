# Phone test (Expo Go, Android)

Goal: run the app on a real phone for the first time and write down what breaks. Use dummy files only.

## One-time setup (you)
1. **Firewall (admin PowerShell on Windows).** WSL's network sits behind a Hyper-V firewall that blocks inbound by default:
   ```powershell
   New-NetFirewallHyperVRule -Name "Palmdeck-dev" -DisplayName "Palmdeck dev (Expo + backend)" -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts 3100,8081 -Action Allow
   ```
   Remove it afterwards: `Remove-NetFirewallHyperVRule -Name "Palmdeck-dev"`.
2. **Phone and PC on the same Wi-Fi.** The PC's LAN address was `192.168.0.6` (check with `ipconfig`; if it changed, use the new one everywhere below).
3. **Install Expo Go** from expo.dev/go (Android APK) or the Play Store.
4. In the phone's browser open `http://192.168.0.6:3100/health`. You should see `{"status":"ok",...}`. If not, the firewall step did not work; stop here.

## Start the servers (me, or you in WSL)
Backend (env lives in `~/palmdeck-demo-run/state/backend.env`, outside the repo):
```bash
cd <your project folder>/backend && (set -a; . ~/palmdeck-demo-run/state/backend.env; set +a; npx tsx src/server.ts)
```
Phone app server:
```bash
cd <your project folder>/app && REACT_NATIVE_PACKAGER_HOSTNAME=192.168.0.6 EXPO_PUBLIC_API_URL=http://192.168.0.6:3100 npx expo start --lan --port 8081
```
Open `exp://192.168.0.6:8081` in Expo Go. Sign in with `demo@example.com` (password in your notes).

A dry-run connector (never locks or shuts down your machine) to pair with:
```bash
cd <your project folder>/connector && export PATH=$HOME/.dotnet:$PATH && PALMDECK_URL=http://192.168.0.6:3100 PALMDECK_DRY_RUN=1 PALMDECK_PC_NAME="Test PC" PALMDECK_STATE_DIR=$(mktemp -d) PALMDECK_APPROVED_FOLDERS=$HOME/palmdeck-demo-files dotnet run --project Palmdeck.Connector
```
It prints a code (valid about 2 minutes). Type it into the phone's Pair page, then press Allow in that terminal.

## Checklist (tick as you go; write what you saw next to any failure)
**Start and sign-in**
- [ ] App opens in Expo Go without a red error screen
- [ ] Sign in works; a wrong password shows a plain message
- [ ] Layout fits: nothing cut off, status bar icons readable (dark on cream)

**Navigation**
- [ ] 4 tabs work; the floating tab bar is not hidden by the phone's gesture bar
- [ ] My PCs → Pair a PC / Connect your AI open as pages; **Android Back** returns to My PCs
- [ ] Back from a tab exits or goes to the first tab (note which)

**Pairing**
- [ ] Scan the QR code with the in-app camera (needs the camera permission prompt)
- [ ] Typing the code also works
- [ ] "Yes, pair" → "Press Allow on your PC" → Allow → "All set"
- [ ] A used or expired code gives a clear message

**Connect your AI**
- [ ] Pick a provider card; **keyboard does not hide** the field you type in or the Connect button
- [ ] Paste a key → Connect → "Connected" (use a free-tier key)

**Chat and approvals**
- [ ] "Send me my latest resume" → plan shows → file arrives
- [ ] "Lock my PC" → Approve/Reject appears and is reachable without hunting
- [ ] Stop bar works while a task runs
- [ ] History shows the tasks with icons; Approvals lists a waiting request

**Comfort and access**
- [ ] Phone Settings → font size at the largest: buttons and tab labels still readable, nothing overlaps
- [ ] TalkBack on: each tab, each button reads a useful name ("Allow: Lock the PC")
- [ ] Rotate the phone (the app may be portrait-only; note what happens)

## After the test
Send me the list of failures (a screenshot of each helps). Remove the firewall rule. Stop the servers.

## Google sign-in (needs the signed APK, not Expo Go)
Expo Go cannot do Google sign-in, so the button is hidden there. To test it:
1. Server has `PALMDECK_GOOGLE_CLIENT_IDS` set (the Web client id); `/health` then shows `"google":"on"`.
2. Google Cloud: a **Web** client and an **Android** client (package `app.palmdeck.phone`, SHA-1 of the signing key). The Google account must be a test user while the consent screen is in Testing mode. Its email must match a Palmdeck account (sign-up closed) or sign-up must be open.
3. Install the signed APK from the CI run (artifact `palmdeck-android-preview-apk`), enter the server address, tap **Continue with Google**.
In the browser preview the button is Google's own web button; add `http://localhost:8082` to the Web client's "Authorized JavaScript origins" first.
