import Constants from "expo-constants";
import { Platform, TurboModuleRegistry } from "react-native";

// Google sign-in is native code, so it exists only in a real build (development build or the APK), never in Expo Go or the browser.
// The module is loaded on demand, so a missing native module can never crash the app at start-up.
type GoogleModule = typeof import("@react-native-google-signin/google-signin");

export const webClientId = (): string => {
  const v = (Constants.expoConfig?.extra as { googleWebClientId?: unknown } | undefined)?.googleWebClientId;
  return typeof v === "string" ? v : "";
};

function load(): GoogleModule | null {
  if (Platform.OS !== "android") return null;                                  // browser preview and iOS (not in v0.1): no native Google
  if (Constants.executionEnvironment === "storeClient") return null;           // Expo Go
  // Ask the runtime whether the native part exists BEFORE loading the JavaScript that insists on it (that load is what crashed in Expo Go).
  if (TurboModuleRegistry.get("RNGoogleSignin") === null) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded on demand on purpose: the native module does not exist in Expo Go
  try { return require("@react-native-google-signin/google-signin") as GoogleModule; } catch { return null; }
}

/** True when this build can show a working "Continue with Google" button. */
export const googleSupported = (): boolean => webClientId() !== "" && load() !== null;

export type GoogleResult = { ok: true; idToken: string } | { ok: false; cancelled: boolean };

/** Opens Google's account chooser and returns Google's signed ID token (the server verifies it; the app never trusts it itself). */
export async function getGoogleIdToken(): Promise<GoogleResult> {
  const m = load();
  if (!m) return { ok: false, cancelled: false };
  try {
    m.GoogleSignin.configure({ webClientId: webClientId() });
    await m.GoogleSignin.hasPlayServices();
    const r = await m.GoogleSignin.signIn();
    const token = r.type === "success" ? r.data.idToken : null;
    return token ? { ok: true, idToken: token } : { ok: false, cancelled: r.type === "cancelled" };
  } catch (e) {
    return { ok: false, cancelled: (e as { code?: string }).code === m.statusCodes.SIGN_IN_CANCELLED };
  }
}

/** Forget the Google choice on this phone when signing out, so the next sign-in shows the account chooser again. */
export async function googleSignOut(): Promise<void> {
  try { await load()?.GoogleSignin.signOut(); } catch { /* nothing to forget */ }
}
