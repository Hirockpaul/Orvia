import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { PushMessage, PushOutcome, PushSender } from "./sender.js";

const TOKEN_URI = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

const ServiceAccount = z.object({
  project_id: z.string().regex(/^[a-z0-9-]{4,64}$/),
  client_email: z.string().email(),
  private_key: z.string().includes("PRIVATE KEY"),
}).passthrough();
export type ServiceAccount = z.infer<typeof ServiceAccount>;

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** Firebase Cloud Messaging via the HTTP v1 API. No Firebase SDK: a signed JWT + two fetch calls. */
export class FcmSender implements PushSender {
  private cached?: { token: string; exp: number };
  constructor(
    private readonly sa: ServiceAccount,
    private readonly doFetch: typeof fetch = fetch,
    private readonly now: () => number = () => Date.now(),
    private readonly timeoutMs = 10_000,
  ) {}

  static fromFile(path: string, doFetch?: typeof fetch): FcmSender {
    return new FcmSender(ServiceAccount.parse(JSON.parse(readFileSync(path, "utf8"))), doFetch);
  }

  /** The signed assertion Google exchanges for an access token. Exposed for tests. */
  assertion(): string {
    const iat = Math.floor(this.now() / 1000);
    const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = b64url(JSON.stringify({ iss: this.sa.client_email, scope: SCOPE, aud: TOKEN_URI, iat, exp: iat + 3600 }));
    const sig = createSign("RSA-SHA256").update(`${head}.${claims}`).sign(this.sa.private_key);
    return `${head}.${claims}.${b64url(sig)}`;
  }

  private async accessToken(): Promise<string | null> {
    if (this.cached && this.cached.exp > this.now() + 60_000) return this.cached.token;
    try {
      const res = await this.doFetch(TOKEN_URI, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: this.assertion() }),
        signal: AbortSignal.timeout(this.timeoutMs), redirect: "error",
      });
      if (!res.ok) return null;
      const j = z.object({ access_token: z.string().min(10), expires_in: z.number().int().positive() }).safeParse(await res.json());
      if (!j.success) return null;
      this.cached = { token: j.data.access_token, exp: this.now() + j.data.expires_in * 1000 };
      return j.data.access_token;
    } catch { return null; }
  }

  async send(token: string, msg: PushMessage): Promise<PushOutcome> {
    const access = await this.accessToken();
    if (!access) return "error";
    try {
      const res = await this.doFetch(`https://fcm.googleapis.com/v1/projects/${this.sa.project_id}/messages:send`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${access}` },
        body: JSON.stringify({ message: { token, notification: { title: msg.title, body: msg.body }, data: msg.data, android: { priority: "HIGH" } } }),
        signal: AbortSignal.timeout(this.timeoutMs), redirect: "error",
      });
      if (res.ok) return "ok";
      if (res.status === 401) this.cached = undefined; // expired/revoked access token: fetch a new one next time
      if (res.status === 404) return "invalid_token";    // FCM: UNREGISTERED
      return "error";                                     // response body deliberately ignored
    } catch { return "error"; }
  }
}
