import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import type { TokenStore } from "@/api/client";
import type { Tokens } from "@/api/types";
import { parseShortcuts } from "@/chat/shortcuts";

// Keys may only contain letters, digits, ".", "-", "_". WHEN_UNLOCKED_THIS_DEVICE_ONLY: not readable while the phone
// is locked and never copied to another device through backups.
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const SESSION = "palmdeck.session";
const SERVER = "palmdeck.server";
const SHORTCUTS = "palmdeck.shortcuts";

// WEB PREVIEW ONLY: browsers have no secure storage. sessionStorage is wiped when the tab closes, but page scripts can read it,
// so the web build is for looking at the screens, not for real use. Phones always use SecureStore.
const web = Platform.OS === "web" && typeof sessionStorage !== "undefined";
const get = (k: string) => (web ? Promise.resolve(sessionStorage.getItem(k)) : SecureStore.getItemAsync(k, OPTS));
const put = async (k: string, v: string) => { if (web) sessionStorage.setItem(k, v); else await SecureStore.setItemAsync(k, v, OPTS); };
const del = async (k: string) => { if (web) sessionStorage.removeItem(k); else await SecureStore.deleteItemAsync(k, OPTS); };

export const secureTokenStore: TokenStore = {
  async load(): Promise<Tokens | null> {
    try {
      const raw = await get(SESSION);
      if (!raw) return null;
      const t = JSON.parse(raw) as Partial<Tokens>;
      return typeof t.token === "string" && typeof t.refreshToken === "string" ? { token: t.token, refreshToken: t.refreshToken } : null;
    } catch { return null; }                       // unreadable = signed out, never a crash
  },
  async save(t) { await put(SESSION, JSON.stringify(t)); },
  // Saved commands go with the session, so another account signing in on this phone never sees them.
  async clear() { await del(SESSION).catch(() => undefined); await del(SHORTCUTS).catch(() => undefined); },
};

export const serverStore = {
  load: async (): Promise<string | null> => get(SERVER).catch(() => null),
  save: (url: string) => put(SERVER, url),
};

export const shortcutStore = {
  load: async (): Promise<string[]> => parseShortcuts(await get(SHORTCUTS).catch(() => null)),
  save: (list: string[]) => put(SHORTCUTS, JSON.stringify(list)).catch(() => undefined),   // losing a shortcut is not worth an error screen
};
