import { googleSignOut } from "@/auth/google";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiClient } from "@/api/client";
import { normalizeServerUrl } from "@/api/server-url";
import { forgetPush } from "@/notify/push";
import { secureTokenStore, serverStore } from "./secure-store";

type Status = "loading" | "out" | "in";

interface Session {
  status: Status;
  serverUrl: string;
  /** Throws ApiError / Error("bad_server"). */
  signIn(serverUrl: string, email: string, password: string): Promise<void>;
  signInWithGoogle(serverUrl: string, idToken: string): Promise<void>;
  register(serverUrl: string, email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  deleteAccount(password: string): Promise<void>;
  api: ApiClient;
}

const Ctx = createContext<Session | null>(null);
export const useSession = () => { const s = useContext(Ctx); if (!s) throw new Error("useSession outside SessionProvider"); return s; };

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("loading");
  const [serverUrl, setServerUrl] = useState(process.env.EXPO_PUBLIC_API_URL ?? "");
  const apiRef = useRef<ApiClient | null>(null);

  const makeClient = useCallback((url: string) => {
    apiRef.current = new ApiClient({ baseUrl: url, store: secureTokenStore, onSignedOut: () => setStatus("out") });
    return apiRef.current;
  }, []);

  useEffect(() => {
    (async () => {
      const saved = await serverStore.load();
      const url = saved && normalizeServerUrl(saved);
      if (!url) return setStatus("out");
      setServerUrl(url);
      setStatus((await makeClient(url).hasSession()) ? "in" : "out");
    })().catch(() => setStatus("out"));
  }, [makeClient]);

  const value = useMemo<Session>(() => {
    const prepare = (raw: string) => {
      const url = normalizeServerUrl(raw);
      if (!url) throw new Error("bad_server");
      return { url, client: makeClient(url) };
    };
    return {
      status, serverUrl,
      // A proxy so screens always talk to the current client, even after the server address changes.
      // The proxy reads the ref when a method is CALLED (never during render), so it is safe despite the lint rule.
      // eslint-disable-next-line react-hooks/refs
      api: new Proxy({} as ApiClient, { get: (_t, p) => { const c = apiRef.current; if (!c) throw new Error("no_client"); const v = (c as never)[p as never] as unknown; return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(c) : v; } }),
      async signIn(raw, email, password) {
        const { url, client } = prepare(raw);
        await client.login(email.trim().toLowerCase(), password);
        await serverStore.save(url); setServerUrl(url); setStatus("in");
      },
      async signInWithGoogle(raw, idToken) {
        const { url, client } = prepare(raw);
        await client.loginWithGoogle(idToken);
        await serverStore.save(url); setServerUrl(url); setStatus("in");
      },
      async register(raw, email, password) {
        const { url, client } = prepare(raw);
        await client.register(email.trim().toLowerCase(), password);
        await client.login(email.trim().toLowerCase(), password);
        await serverStore.save(url); setServerUrl(url); setStatus("in");
      },
      async signOut() { if (apiRef.current) await forgetPush(apiRef.current); await apiRef.current?.logout(); await googleSignOut(); setStatus("out"); },
      // The server removes the push token with the account, so there is nothing to unregister first.
      async deleteAccount(password) { await apiRef.current?.deleteAccount(password); setStatus("out"); },
    };
  }, [status, serverUrl, makeClient]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
