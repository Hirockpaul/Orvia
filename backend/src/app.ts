import Fastify from "fastify";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import type { Pool } from "pg";
import { authRoutes } from "./routes/auth.js";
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
  aiProvider?: AiProvider;     // fallback for tests/operators. Normal use: each user connects their own AI in the app (PUT /ai/settings)
  aiFetch?: typeof fetch;      // tests only: replaces the guarded fetch used for users' AI calls
  allowPrivateAiUrls?: boolean; // dev only: lets a user point at a LAN/localhost AI (e.g. Ollama). Off by default (SSRF protection)
  approvalSigningKey?: string; // PKCS8 DER base64; without it, risky commands answer 409 approval_required
}

export function buildApp(opts: AppOptions = {}) {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test" });

  app.get("/health", async () => ({ status: "ok", service: "orvia-backend" }));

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
    app.register(authRoutes, { pool: opts.pool, rateLimitMax: opts.rateLimitMax ?? 10 });
    app.register(auditRoutes, { pool: opts.pool });

    const registry = new ConnectorRegistry();
    app.register(pcRoutes, { pool: opts.pool, registry });
    app.register(websocket, { options: { maxPayload: 64 * 1024 } });
    let sender = opts.pushSender;
    if (!sender) {
      const f = process.env.FCM_SERVICE_ACCOUNT_FILE;
      try { sender = f ? FcmSender.fromFile(f) : noopSender; } catch { sender = noopSender; } // bad file: run without push rather than crash
    }
    const notifier = new Notifier(opts.pool, sender);
    app.register(pushRoutes, { pool: opts.pool, rateLimitMax: opts.rateLimitMax ?? 10 });
    app.register(connectorRoutes, { pool: opts.pool, registry, notifier });
    const signingKey = opts.approvalSigningKey ?? process.env.APPROVAL_SIGNING_KEY;
    const signer = signingKey ? new ApprovalSigner(signingKey) : undefined;
    app.register(commandRoutes, { pool: opts.pool, registry, rateLimitMax: opts.rateLimitMax ?? 10, signer, notifier });
    const executor = new Executor(opts.pool, registry, !!signer, notifier);
    app.register(taskRoutes, { pool: opts.pool, executor, rateLimitMax: opts.rateLimitMax ?? 10 });
    if (signer) app.register(approvalRoutes, { pool: opts.pool, registry, signer, rateLimitMax: opts.rateLimitMax ?? 10, executor });
    const box = new KeyBox({ masterKeyB64: process.env.AI_KEY_ENCRYPTION_KEY, jwtSecret: secret });
    const factory = { allowPrivate: opts.allowPrivateAiUrls ?? process.env.ORVIA_ALLOW_PRIVATE_AI_URLS === "1", fetchImpl: opts.aiFetch };
    app.register(aiRoutes, { pool: opts.pool, box, factory, rateLimitMax: opts.rateLimitMax ?? 10 });
    const resolveAi = async (userId: string) => (await loadUserProvider(opts.pool!, box, userId, factory)) ?? opts.aiProvider ?? null;
    app.register(planRoutes, { pool: opts.pool, resolveAi, rateLimitMax: opts.rateLimitMax ?? 10 });
    app.register(transferRoutes, { pool: opts.pool, registry, rateLimitMax: opts.rateLimitMax ?? 10 });
    app.register(pairingRoutes, { pool: opts.pool, secret, rateLimitMax: opts.rateLimitMax ?? 10, serverKey: signer?.publicKeyB64 });
  }

  return app;
}
