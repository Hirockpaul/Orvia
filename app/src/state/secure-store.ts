import * as SecureStore from "expo-secure-store";
import type { TokenStore } from "@/api/client";
import type { Tokens } from "@/api/types";

// Keys may only contain letters, digits, ".", "-", "_". WHEN_UNLOCKED_THIS_DEVICE_ONLY: not readable while the phone
// is locked and never copied to another device through backups.
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const SESSION = "orvia.session";
const SERVER = "orvia.server";

export const secureTokenStore: TokenStore = {
  async load(): Promise<Tokens | null> {
    try {
      const raw = await SecureStore.getItemAsync(SESSION, OPTS);
      if (!raw) return null;
      const t = JSON.parse(raw) as Partial<Tokens>;
      return typeof t.token === "string" && typeof t.refreshToken === "string" ? { token: t.token, refreshToken: t.refreshToken } : null;
    } catch { return null; }                       // unreadable = signed out, never a crash
  },
  async save(t) { await SecureStore.setItemAsync(SESSION, JSON.stringify(t), OPTS); },
  async clear() { await SecureStore.deleteItemAsync(SESSION, OPTS).catch(() => undefined); },
};

export const serverStore = {
  load: async (): Promise<string | null> => SecureStore.getItemAsync(SERVER, OPTS).catch(() => null),
  save: (url: string) => SecureStore.setItemAsync(SERVER, url, OPTS),
};
