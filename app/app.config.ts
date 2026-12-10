import type { ExpoConfig } from "expo/config";

// app.json holds the fixed settings; this file adds the ones that differ per build (see BUILD.md).
//   PALMDECK_ALLOW_CLEARTEXT=1  allow plain http (a dev server on your home network). Used ONLY by the "preview" build; the store build never does.
//   PALMDECK_VERSION_CODE       Android versionCode for builds made outside EAS (EAS numbers its own builds).
//   GOOGLE_SERVICES_JSON     path to Firebase's google-services.json (needed for push). Never commit that file.
export default ({ config }: { config: ExpoConfig }): ExpoConfig => ({
  ...config,
  android: {
    ...config.android,
    versionCode: Number(process.env.PALMDECK_VERSION_CODE ?? 1),
    ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
    // Camera (QR pairing) and notifications are the only permissions the app needs; nothing else is requested.
    permissions: ["android.permission.CAMERA", "android.permission.POST_NOTIFICATIONS"],
    // Libraries add more by default (microphone for video recording, drawing over other apps, shared storage). We use none of them:
    // files are saved in the app's own folder, and we never record audio. Blocking keeps the store listing honest.
    blockedPermissions: [
      "android.permission.RECORD_AUDIO", "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE",
    ],
    // The app keeps login tokens on the phone: do not let Android copy app data to cloud backups.
    allowBackup: false,
  },
  plugins: [
    ...(config.plugins ?? []),
    ["expo-notifications", { color: "#5b8cff" }],
    ["expo-build-properties", { android: { usesCleartextTraffic: process.env.PALMDECK_ALLOW_CLEARTEXT === "1" } }],
  ],
});
