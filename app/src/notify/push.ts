import { Platform } from "react-native";
import type { ApiClient } from "@/api/client";
import { tapTarget } from "@/approvals/model";

// Push is Android-only in v0.1. expo-notifications is loaded lazily so the web preview never touches it.
// A missing Firebase config or a denied permission just means "no push": nothing here may break the app.

let lastToken: string | null = null;
const supported = () => Platform.OS === "android";

/** Ask permission, get this phone's FCM token and tell the server. Returns false when push isn't available. */
export async function registerForPush(api: ApiClient): Promise<boolean> {
  if (!supported()) return false;
  try {
    const N = await import("expo-notifications");
    N.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }) });
    await N.setNotificationChannelAsync("approvals", { name: "Approvals", importance: N.AndroidImportance.HIGH });
    let perm = await N.getPermissionsAsync();
    if (!perm.granted) perm = await N.requestPermissionsAsync();
    if (!perm.granted) return false;
    const t = await N.getDevicePushTokenAsync();
    if (typeof t.data !== "string") return false;
    await api.registerPush(t.data);
    lastToken = t.data;
    return true;
  } catch { return false; }
}

/** Sign-out: stop this phone getting the account's notifications. Best effort, never blocks signing out. */
export async function forgetPush(api: ApiClient): Promise<void> {
  const t = lastToken; lastToken = null;
  if (!t) return;
  await Promise.race([api.unregisterPush(t).catch(() => undefined), new Promise((r) => setTimeout(r, 3000))]);
}

/** Calls `open` with a validated approval id when the user taps an approval notification (also when it launched the app). */
export function listenForTaps(open: (approvalId: string) => void): () => void {
  if (!supported()) return () => undefined;
  let stop = () => undefined as void;
  let cancelled = false;
  (async () => {
    const N = await import("expo-notifications");
    if (cancelled) return;
    const handle = (r: { actionIdentifier: string; notification: { request: { content: { data?: unknown } } } }) => {
      if (r.actionIdentifier !== N.DEFAULT_ACTION_IDENTIFIER) return;
      const target = tapTarget(r.notification.request.content.data);
      if (target) open(target.approvalId);
    };
    const sub = N.addNotificationResponseReceivedListener(handle);
    stop = () => sub.remove();
    const last = await N.getLastNotificationResponseAsync();
    if (last) { handle(last); await N.clearLastNotificationResponseAsync(); }
  })().catch(() => undefined);
  return () => { cancelled = true; stop(); };
}
