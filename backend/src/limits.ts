import type { FastifyRequest } from "fastify";

/**
 * Rate-limit settings for a route. Signed-in routes are counted per user: many phones share one mobile-carrier
 * address, and one noisy user must not lock out the rest. Everything else is counted per network address.
 */
const byUser = (req: FastifyRequest) => (req.user as { sub?: string } | null | undefined)?.sub ?? req.ip;
export const perMinute = (max: number, opts: { perUser?: boolean } = { perUser: true }) => ({
  config: { rateLimit: { max, timeWindow: "1 minute", ...(opts.perUser === false ? {} : { keyGenerator: byUser }) } },
});
