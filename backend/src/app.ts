import Fastify from "fastify";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import type { Pool } from "pg";
import { authRoutes } from "./routes/auth.js";
import { makeGoogleVerifier, googleClientIdsFromEnv, type GoogleVerifier } from "./google.js";
import { accountRoutes } from "./routes/account.js";
import { auditRoutes } from "./routes/audit.js";
import websocket from "@fastify/websocket";
import { ConnectorRegistry } from "./connectors.js";
import { connectorRoutes } from "./routes/connector.js";
import { pcRoutes } from "./routes/pcs.js";
import { pairingRoutes } from "./routes/pairing.js";
import { commandRoutes } from "./routes/commands.js";
import { approvalRoutes } from "./routes/approvals.js";
import { ApprovalSigner } from "./approvals.js";
import { transferRoutes } from "./routes/transfers.js";
import { pushRoutes } from "./routes/push.js";
import { Notifier } from "./push/notifier.js";
import { FcmSender } from "./push/fcm.js";
import { noopSender, type PushSender } from "./push/sender.js";
import { taskRoutes } from "./routes/tasks.js";
import { Executor } from "./executor.js";
import { planRoutes } from "./routes/plan.js";
import type { AiProvider } from "./ai/index.js";
import { KeyBox } from "./ai/keybox.js";
import { loadUserProvider } from "./ai/user.js";
import { aiRoutes } from "./routes/ai.js";

declare module "fastify" {
  interface FastifyInstance {
    authenticate: (req: import("fastify").FastifyRequest) => Promise<void>;
  }
}
declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: { sub: string };
    user: { sub: string };
  }
}

export interface AppOptions {
  pool?: Pool;
  jwtSecret?: string;
  rateLimitMax?: number;
  pushSender?: PushSender;     // tests inject a fake; otherwise FCM from FCM_SERVICE_ACCOUNT_FILE (none = pushes are skipped)
  corsOrigins?: string[];      // browsers only (the web preview). Exact origins, never "*". Default: none (phones don't need CORS)
  aiProvider?: AiProvider;     // fallback for tests/operators. Normal use: each user connects their own AI in the app (PUT /ai/settings)
  aiFetch?: typeof fetch;      // tests only: replaces the guarded fetch used for users' AI calls
  allowPrivateAiUrls?: boolean; // dev only: lets a user point at a LAN/localhost AI (e.g. Ollama). Off by default (SSRF protection)
  trustProxy?: boolean | number; // how many reverse proxies sit in front (their X-Forwarded-For is believed). Default none; env PALMDECK_TRUST_PROXY=<hops>
  googleVerifier?: GoogleVerifier; // tests inject one; otherwise built from PALMDECK_GOOGLE_CLIENT_IDS (none set = Google login is off)
  approvalSigningKey?: string; // PKCS8 DER base64; without it, risky commands answer 409 approval_required
}

export function buildApp(opts: AppOptions = {}) {
  // Believe X-Forwarded-For only from this many proxies in front of us (0 = none: a client can then never pick its own address).
  const envHops = Number(process.env.PALMDECK_TRUST_PROXY);
  const hops = opts.trustProxy === true ? 1 : opts.trustProxy === false ? 0 : (opts.trustProxy ?? (Number.isInteger(envHops) && envHops > 0 ? envHops : 0));
  const app = Fastify({ logger: process.env.NODE_ENV !== "test", trustProxy: hops > 0 ? (_addr: string, hop: number) => hop < hops : false });

  // Defense in depth: the reverse proxy adds these in production, but the server must not rely on that (direct access,
  // dev, a misconfigured proxy). This is a JSON API, so nothing here may ever be framed, sniffed, cached or scripted.
  // A route that sets its own value (file downloads) keeps it.
  app.addHook("onSend", async (_req, reply, payload) => {
    const set = (k: string, v: string) => { if (!reply.hasHeader(k)) reply.header(k, v); };
    set("x-content-type-options", "nosniff");
    set("referrer-policy", "no-referrer");
    set("cache-control", "no-store");
    set("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    set("cross-origin-resource-policy", "same-origin");
    return payload;
  });

  // CORS for the browser preview only. Exact-match allowlist (PALMDECK_CORS_ORIGINS="http://localhost:8082,..."); anything else gets no headers.
  const cors = new Set((opts.corsOrigins ?? (process.env.PALMDECK_CORS_ORIGINS ?? "").split(",")).map((o) => o.trim()).filter((o) => /^https?:\/\/[^*\s/]+$/.test(o)));
  if (cors.size > 0) {
    app.addHook("onRequest", async (req, reply) => {
      const origin = req.headers.origin;
      reply.header("vary", "Origin");
      if (!origin || !cors.has(origin)) return;
      reply.header("access-control-allow-origin", origin);
      reply.header("access-control-allow-headers", "authorization, content-type");
      reply.header("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
      reply.header("access-control-max-age", "600");
      reply.header("access-control-expose-headers", "x-palmdeck-sha256");   // the app checks a downloaded file against it
      if (req.method === "OPTIONS") return reply.code(204).send();
    });
  }

  // Public on purpose: monitors use it, and the phone reads `registration` to hide "Create an account" on a closed server.
  app.get("/health", async () => ({ status: "ok", service: "palmdeck-backend", registration: process.env.PALMDECK_REGISTRATION === "closed" ? "closed" : "open",
    google: opts.googleVerifier || googleClientIdsFromEnv(process.env).length ? "on" : "off" }));

  if (opts.pool) {
    const secret = opts.jwtSecret ?? process.env.JWT_SECRET;
    if (!secret || secret.length < 32) throw new Error("JWT_SECRET must be set (>= 32 chars)");

    app.register(jwt, { secret, sign: { expiresIn: "15m" } });
    app.register(rateLimit, { global: false });
    app.decorate("authenticate", async (req) => {
      try {
        await req.jwtVerify();
      } catch {
        const e = new Error("Unauthorized") as Error & { statusCode: number };
        e.statusCode = 401;
        throw e;
      }
    });
    const googleIds = googleClientIdsFromEnv(process.env);
    app.register(authRoutes, { pool: opts.pool, rateLimitMax: opts.rateLimitMax ?? 10,
      googleVerifier: opts.googleVerifier ?? (googleIds.length ? makeGoogleVerifier(googleIds) : undefined) });
    app.register(auditRoutes, { pool: opts.pool, rateLimitMax: opts.rateLimitMax ?? 10 });

    const registry = new ConnectorRegistry();
    app.register(pcRoutes, { pool: opts.pool, registry, rateLimitMax: opts.rateLimitMax ?? 10 });
    app.register(accountRoutes, { pool: opts.pool, registry, rateLimitMax: opts.rateLimitMax ?? 10 });
    app.register(websocket, { options: { maxPayload: 64 * 1024 } });
    let sender = opts.pushSender;
    if (!sender) {
      const f = process.env.FCM_SERVICE_ACCOUNT_FILE;
      try { sender = f ? FcmSender.fromFile(f) : noopSender; } catch { sender = noopSender; } // bad file: run without push rather than crash
    }
    const notifier = new Notifier(opts.pool, sender);
    app.register(pushRoutes, { pool: opts.pool, rateLimitMax: opts.rateLimitMax ?? 10 });
    app.register(connectorRoutes, { pool: opts.pool, registry, notifier, rateLimitMax: opts.rateLimitMax ?? 10 });
    const signingKey = opts.approvalSigningKey ?? process.env.APPROVAL_SIGNING_KEY;
    const signer = signingKey ? new ApprovalSigner(signingKey) : undefined;
    app.register(commandRoutes, { pool: opts.pool, registry, rateLimitMax: opts.rateLimitMax ?? 10, signer, notifier });
    const executor = new Executor(opts.pool, registry, !!signer, notifier);
    app.register(taskRoutes, { pool: opts.pool, executor, rateLimitMax: opts.rateLimitMax ?? 10 });
    if (signer) app.register(approvalRoutes, { pool: opts.pool, registry, signer, rateLimitMax: opts.rateLimitMax ?? 10, executor });
    const box = new KeyBox({ masterKeyB64: process.env.AI_KEY_ENCRYPTION_KEY, jwtSecret: secret });
    const factory = { allowPrivate: opts.allowPrivateAiUrls ?? process.env.PALMDECK_ALLOW_PRIVATE_AI_URLS === "1", fetchImpl: opts.aiFetch };
    app.register(aiRoutes, { pool: opts.pool, box, factory, rateLimitMax: opts.rateLimitMax ?? 10 });
    const resolveAi = async (userId: string) => (await loadUserProvider(opts.pool!, box, userId, factory)) ?? opts.aiProvider ?? null;
    app.register(planRoutes, { pool: opts.pool, resolveAi, rateLimitMax: opts.rateLimitMax ?? 10 });
    app.register(transferRoutes, { pool: opts.pool, registry, rateLimitMax: opts.rateLimitMax ?? 10 });
    app.register(pairingRoutes, { pool: opts.pool, secret, rateLimitMax: opts.rateLimitMax ?? 10, serverKey: signer?.publicKeyB64 });
  }

  return app;
}
