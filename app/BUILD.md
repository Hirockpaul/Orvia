# Building the Android app (step 14)

Three ways, from "try it on my phone today" to "in the Play Store".

## 1. Get a test APK from CI (no account, no tools needed)
Every push builds a real APK on GitHub (`android-apk` job, real Gradle build, manifest checked).
1. GitHub → **Actions** → the latest **CI** run → **Artifacts** → `palmdeck-android-preview-apk` → download and unzip → `palmdeck-preview.apk`.
2. Send it to your phone and open it (allow "install unknown apps" for your file manager or browser when asked).
3. In the app's sign-in screen enter your server (`https://your-domain`, or `http://192.168.x.x:3100` for a development server on your home Wi-Fi).

This is the **preview** build: it is signed with a debug key (fine for your own phone, **not for other people or the store**) and it allows plain `http` so it can reach a development server. **Do not share it.** Push notifications do not work in it until you add Firebase (step 3 below).

## 2. Build it yourself
```bash
cd app && npm ci
PALMDECK_ALLOW_CLEARTEXT=1 CI=1 npx expo prebuild --platform android --no-install
cd android && ./gradlew assembleRelease           # needs JDK 17 and the Android SDK (ANDROID_HOME)
# -> app/build/outputs/apk/release/app-release.apk
```
`app/android/` is generated and git-ignored: never edit it, change `app.json` / `app.config.ts` instead.

## 3. Firebase (push notifications)
1. Firebase console → new project → add an **Android app** with package name **`app.palmdeck.phone`** → download `google-services.json`.
2. Keep that file **out of git** (it is ignored). Build with `GOOGLE_SERVICES_JSON=./google-services.json`.
3. Backend: in Firebase → Project settings → Service accounts → generate a private key (JSON) → give it to the server as `FCM_SERVICE_ACCOUNT_FILE` (see `deploy/server/README.md`).
4. For EAS builds upload the file as an EAS file secret: `eas secret:create --scope project --name GOOGLE_SERVICES_JSON --type file --value ./google-services.json`.

## 4. Play Store release with EAS (needs accounts: Expo free, Google Play developer one-time fee)
```bash
npm i -g eas-cli && eas login
eas init                                  # links the project to your Expo account
eas build --platform android --profile production      # produces a signed .aab; EAS creates and holds the upload keystore for you
eas submit --platform android --profile production     # to the INTERNAL testing track as a draft
```
`eas.json` has two profiles: **preview** (APK, allows http, for you) and **production** (app bundle, no http, auto-incremented version code).
Download the keystore once (`eas credentials`) and keep a copy in your password manager: losing the upload key is painful to recover.

### Play Console checklist (the parts only you can do)
- [ ] Developer account and the app entry (name, default language, free/paid).
- [ ] **Privacy policy URL**: required (the app handles login and device data). A draft is in `docs/PRIVACY.md`; get it reviewed and host it on a public page.
- [ ] **Data safety form**: email + password (account), the files you choose to send (in transit only), push token, approval/audit history. State encryption in transit: yes. Data deletion: in the app, My PCs → Delete my account (password required; removes everything at once).
- [ ] **Permissions declarations**: Camera (scan the pairing QR) and Notifications (approvals). The app requests nothing else; the build checks this in CI.
- [ ] Content rating questionnaire, target audience (not for children), ads: none.
- [ ] Store listing: short + full description, 2+ phone screenshots (`docs/screenshots/` are from the web build: take real ones on a phone), icon, feature graphic.
- [ ] A **testing track** with testers first. New personal developer accounts must run a closed test with a minimum number of testers for a minimum number of days before production: check Google's current rules.
- [ ] App access: give Google reviewers a test account and say pairing needs a Windows PC (include the connector download and a demo video).
- [ ] The **claims** in the listing must match what is built (no "AI controls everything"; say approvals are needed for risky actions).

## What the build guarantees (checked in CI on the real APK)
- package `app.palmdeck.phone`; the JavaScript bundle and native code are inside;
- permissions: camera, notifications, internet, vibrate only. **No** microphone, **no** drawing over other apps, **no** shared-storage access;
- Android cloud backup is off (the app keeps login tokens);
- the store build refuses plain http (the preview build allows it on purpose).

## Not verified yet
Installing and running the APK on a real device, the camera scan, push (needs Firebase), `eas build` and `eas submit` (need your accounts), the Play Console steps, and an iOS build (out of scope for v0.1).

## Google sign-in and the signing key
Google matches the app by **package name (`app.palmdeck.phone`) + the SHA-1 of the key that signed it**. The CI APK is signed with the Palmdeck key kept in the repo's private secrets (`PALMDECK_KEYSTORE_B64`, `PALMDECK_KEYSTORE_PASS`); CI fails if the APK's SHA-1 is not the one registered with Google. The key file and password live only in `~/.config/palmdeck/android/` on the owner's machine: back them up in a password manager, and never commit them. A store (Play) build signed by EAS or Play App Signing has a **different** SHA-1: register that one as another Android client too.
