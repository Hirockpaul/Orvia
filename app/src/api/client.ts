import type { AiSettingsInput, AiStatus, Pc, Preset, Tokens } from "./types";

/** Where the session lives between app launches (SecureStore on the phone, memory in tests). */
export interface TokenStore {
  load(): Promise<Tokens | null>;
  save(t: Tokens): Promise<void>;
  clear(): Promise<void>;
}

/** Code is stable and safe to show; the server's text and the user's secrets never end up in an error. */
export type ApiErrorCode = "network" | "unauthorized" | "signed_out" | "bad_request" | "not_found" | "conflict" | "rate_limited" | "server" | "bad_response";

export class ApiError extends Error {
  constructor(public readonly code: ApiErrorCode, public readonly status = 0) { super(code); this.name = "ApiError"; }
}

function codeFor(status: number): ApiErrorCode {
  if (status === 400 || status === 422) return "bad_request";
  if (status === 401) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limited";
  return "server";
}

export interface ClientOptions {
  baseUrl: string; store: TokenStore; fetchImpl?: typeof fetch;
  onSignedOut?: () => void;   // refresh failed: the session is over, show the login screen
  timeoutMs?: number;
}

export class ApiClient {
  private tokens: Tokens | null = null;
  private loaded = false;
  private refreshing: Promise<boolean> | null = null;
  private readonly f: typeof fetch;

  constructor(private readonly o: ClientOptions) { this.f = o.fetchImpl ?? fetch; }

  private async raw(path: string, init: { method: string; body?: unknown; bearer?: string }): Promise<Response> {
    try {
      return await this.f(`${this.o.baseUrl}${path}`, {
        method: init.method,
        headers: { "content-type": "application/json", ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 20_000),
        redirect: "error",                       // never follow a redirect with credentials attached
      });
    } catch { throw new ApiError("network"); }
  }

  private async json<T>(res: Response): Promise<T> {
    if (res.status === 204) return undefined as T;
    try { return (await res.json()) as T; } catch { throw new ApiError("bad_response", res.status); }
  }

  private async current(): Promise<Tokens | null> {
    if (!this.loaded) { this.tokens = await this.o.store.load(); this.loaded = true; }
    return this.tokens;
  }

  /** One refresh at a time: ten screens getting 401 together still use the refresh token only once. */
  private refresh(): Promise<boolean> {
    this.refreshing ??= (async () => {
      const t = await this.current();
      if (!t) return false;
      try {
        const res = await this.raw("/auth/refresh", { method: "POST", body: { refreshToken: t.refreshToken } });
        if (res.ok) {
          const n = await this.json<Tokens>(res);
          if (typeof n?.token !== "string" || typeof n?.refreshToken !== "string") return false;
          this.tokens = { token: n.token, refreshToken: n.refreshToken };
          await this.o.store.save(this.tokens);
          return true;
        }
        if (res.status === 401) return false;    // session really ended (expired, revoked, or stolen+replayed)
        throw new ApiError(codeFor(res.status), res.status);
      } finally { /* cleared below */ }
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async endSession(): Promise<never> {
    this.tokens = null; this.loaded = true;
    await this.o.store.clear();
    this.o.onSignedOut?.();
    throw new ApiError("signed_out", 401);
  }

  /** Authenticated request with one automatic refresh+retry. */
  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let t = await this.current();
    if (!t) return this.endSession();
    let res = await this.raw(path, { method, body, bearer: t.token });
    if (res.status === 401) {
      if (!(await this.refresh())) return this.endSession();
      t = this.tokens!;
      res = await this.raw(path, { method, body, bearer: t.token });
      if (res.status === 401) return this.endSession();
    }
    if (!res.ok) throw new ApiError(codeFor(res.status), res.status);
    return this.json<T>(res);
  }

  // ---- no session needed -------------------------------------------------------------------------------------
  async register(email: string, password: string): Promise<void> {
    const res = await this.raw("/auth/register", { method: "POST", body: { email, password } });
    if (!res.ok) throw new ApiError(codeFor(res.status), res.status);
  }

  async login(email: string, password: string): Promise<void> {
    const res = await this.raw("/auth/login", { method: "POST", body: { email, password } });
    if (!res.ok) throw new ApiError(codeFor(res.status), res.status);
    const t = await this.json<Tokens>(res);
    if (typeof t?.token !== "string" || typeof t?.refreshToken !== "string") throw new ApiError("bad_response", res.status);
    this.tokens = { token: t.token, refreshToken: t.refreshToken }; this.loaded = true;
    await this.o.store.save(this.tokens);
  }

  async logout(): Promise<void> {
    const t = await this.current();
    this.tokens = null; this.loaded = true;
    await this.o.store.clear();                  // local sign-out always succeeds, even offline
    if (t) await this.raw("/auth/logout", { method: "POST", body: { refreshToken: t.refreshToken } }).catch(() => undefined);
  }

  async hasSession(): Promise<boolean> { return (await this.current()) !== null; }

  // ---- typed calls -----------------------------------------------------------------------------------------
  listPcs = async () => (await this.request<{ items: Pc[] }>("GET", "/pcs")).items;
  revokePc = (id: string) => this.request<{ revoked: boolean }>("POST", `/pcs/${encodeURIComponent(id)}/revoke`);

  claimPairing = (code: string) => this.request<{ pairingId: string; pcName: string }>("POST", "/pairing/claim", { code });

  aiStatus = () => this.request<AiStatus>("GET", "/ai/settings");
  aiPresets = async () => (await this.request<{ items: Preset[] }>("GET", "/ai/providers")).items;
  aiSave = (s: AiSettingsInput) => this.request<void>("PUT", "/ai/settings", s);
  aiDisconnect = () => this.request<void>("DELETE", "/ai/settings");
  aiTest = () => this.request<{ ok: boolean; reason?: string }>("POST", "/ai/settings/test");
}
