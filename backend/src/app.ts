import Fastify from "fastify";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import type { Pool } from "pg";
import { authRoutes } from "./routes/auth.js";
import { auditRoutes } from "./routes/audit.js";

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
  }

  return app;
}
