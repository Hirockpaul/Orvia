import { parseApprovals } from "../approvals/model";
import { parseTasks } from "../history/model";
import { sha256Hex } from "./sha256";
import type { AiSettingsInput, AiStatus, Pc, PlanResponse, Preset, Task, Tokens } from "./types";

/** Where the session lives between app launches (SecureStore on the phone, memory in tests). */
export interface TokenStore {
  load(): Promise<Tokens | null>;
  save(t: Tokens): Promise<void>;
  clear(): Promise<void>;
}

/** Code is stable and safe to show; the server's text and the user's secrets never end up in an error. */
export type ApiErrorCode = "network" | "unauthorized" | "signed_out" | "bad_request" | "not_found" | "conflict" | "rate_limited" | "server" | "bad_response";

export class ApiError extends Error {
  /** A short machine word from the server (e.g. "not_configured"), kept only if it looks like one. Never free text. */
  constructor(public readonly code: ApiErrorCode, public readonly status = 0, public readonly reason?: string) { super(code); this.name = "ApiError"; }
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

  constructor(private readonly o: ClientOptions) { this.f = o.fetchImpl ?? ((...a) => fetch(...a)); }   // not a bare `fetch`: browsers throw "Illegal invocation" when it is called as a method

  private async raw(path: string, init: { method: string; body?: unknown; bearer?: string }): Promise<Response> {
    try {
      return await this.f(`${this.o.baseUrl}${path}`, {
        method: init.method,
        headers: { ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}) },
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
  async request<T>(method: string, path: string, body?: unknown, okStatuses: number[] = []): Promise<T> {
    let t = await this.current();
    if (!t) return this.endSession();
    let res = await this.raw(path, { method, body, bearer: t.token });
    if (res.status === 401) {
      if (!(await this.refresh())) return this.endSession();
      t = this.tokens!;
      res = await this.raw(path, { method, body, bearer: t.token });
      if (res.status === 401) return this.endSession();
    }
    if (!res.ok && !okStatuses.includes(res.status)) throw await this.fail(res);
    return this.json<T>(res);
  }

  private async fail(res: Response): Promise<ApiError> {
    let reason: string | undefined;
    try { const b = (await res.json()) as { reason?: unknown }; if (typeof b?.reason === "string" && /^[a-z_]{1,40}$/.test(b.reason)) reason = b.reason; } catch { /* no body */ }
    return new ApiError(codeFor(res.status), res.status, reason);
  }

  /** Authenticated download of raw bytes (same refresh handling). Capped, so a bad server cannot fill the phone's memory. */
  async requestBytes(path: string, maxBytes = 26_214_400, verifySha256 = false): Promise<Uint8Array> {
    let t = await this.current();
    if (!t) return this.endSession();
    let res = await this.raw(path, { method: "GET", bearer: t.token });
    if (res.status === 401) {
      if (!(await this.refresh())) return this.endSession();
      t = this.tokens!;
      res = await this.raw(path, { method: "GET", bearer: t.token });
      if (res.status === 401) return this.endSession();
    }
    if (!res.ok) throw new ApiError(codeFor(res.status), res.status);
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > maxBytes) throw new ApiError("bad_response", res.status);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new ApiError("bad_response", res.status);
    if (verifySha256) {
      // The PC hashed the file before upload; the server checked it on arrival. Checking again here catches a server that changed it.
      const want = (res.headers.get("x-palmdeck-sha256") ?? "").toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(want) || sha256Hex(buf) !== want) throw new ApiError("bad_response", res.status, "hash_mismatch");
    }
    return buf;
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

  /** Signs in with a Google ID token (the server checks it and links by verified email). */
  async loginWithGoogle(idToken: string): Promise<void> {
    const res = await this.raw("/auth/google", { method: "POST", body: { idToken } });
    if (!res.ok) throw new ApiError(codeFor(res.status), res.status, res.status === 403 ? "no_google_account" : undefined);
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

  /** Deletes the account on the server (needs the password again), then forgets the session here. */
  async deleteAccount(password: string): Promise<void> {
    await this.request<void>("DELETE", "/me", { password });
    this.tokens = null; this.loaded = true;
    await this.o.store.clear();
  }

  async hasSession(): Promise<boolean> { return (await this.current()) !== null; }

  // ---- typed calls -----------------------------------------------------------------------------------------
  listPcs = async () => (await this.request<{ items: Pc[] }>("GET", "/pcs")).items;
  revokePc = (id: string) => this.request<{ revoked: boolean }>("POST", `/pcs/${encodeURIComponent(id)}/revoke`);

  /** A plan the policy denies still comes back (403) with its steps and reasons, so the screen can explain why. */
  plan = async (pcId: string, goal: string): Promise<PlanResponse> => {
    const p = await this.request<PlanResponse>("POST", `/pcs/${encodeURIComponent(pcId)}/plan`, { goal }, [403]);
    if (typeof p?.taskId !== "string" || !Array.isArray(p?.steps)) throw new ApiError("bad_response", 403);
    return p;
  };
  listTasks = async () => parseTasks((await this.request<{ items: unknown }>("GET", "/tasks")).items);
  runTask = (id: string) => this.request<{ status: string }>("POST", `/tasks/${encodeURIComponent(id)}/run`);
  stopTask = (id: string) => this.request<{ status: string }>("POST", `/tasks/${encodeURIComponent(id)}/stop`);
  getTask = (id: string) => this.request<Task>("GET", `/tasks/${encodeURIComponent(id)}`);
  listApprovals = async () => parseApprovals((await this.request<{ items: unknown }>("GET", "/approvals")).items);
  registerPush = (token: string) => this.request<void>("POST", "/push/devices", { token, platform: "android" });
  unregisterPush = (token: string) => this.request<void>("DELETE", "/push/devices", { token });
  decide = (approvalId: string, decision: "approve" | "reject") => this.request<{ state: string }>("POST", `/approvals/${encodeURIComponent(approvalId)}/decision`, { decision });
  downloadTransfer = (id: string) => this.requestBytes(`/transfers/${encodeURIComponent(id)}`, undefined, true);

  claimPairing = (code: string) => this.request<{ pairingId: string; pcName: string }>("POST", "/pairing/claim", { code });

  aiStatus = () => this.request<AiStatus>("GET", "/ai/settings");
  aiPresets = async () => (await this.request<{ items: Preset[] }>("GET", "/ai/providers")).items;
  aiSave = (s: AiSettingsInput) => this.request<void>("PUT", "/ai/settings", s);
  aiDisconnect = () => this.request<void>("DELETE", "/ai/settings");
  aiTest = () => this.request<{ ok: boolean; reason?: string; httpStatus?: number }>("POST", "/ai/settings/test");
}
