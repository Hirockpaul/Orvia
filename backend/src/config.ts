import { ApprovalSigner } from "./approvals.js";

export interface ConfigReport { errors: string[]; warnings: string[] }

/**
 * Settings that are fine on a laptop but dangerous on a public server. With NODE_ENV=production the server refuses to start
 * if any of these is wrong, rather than running quietly with a weak setup. Pure function so it can be unit tested.
 */
export function checkProductionConfig(env: Record<string, string | undefined>): ConfigReport {
  const errors: string[] = [], warnings: string[] = [];

  const jwt = env.JWT_SECRET ?? "";
  if (jwt.length < 32) errors.push("JWT_SECRET must be at least 32 characters (try: openssl rand -hex 32)");
  else if (new Set(jwt).size < 10) errors.push("JWT_SECRET looks like a placeholder (too few different characters)");

  const key = env.APPROVAL_SIGNING_KEY;
  if (!key) errors.push("APPROVAL_SIGNING_KEY is not set: without it no risky action can ever be approved, and PCs cannot pin the server key (npm run gen:signing-key)");
  else { try { new ApprovalSigner(key); } catch { errors.push("APPROVAL_SIGNING_KEY is not a valid key (use npm run gen:signing-key)"); } }

  const master = env.AI_KEY_ENCRYPTION_KEY;
  if (!master) errors.push("AI_KEY_ENCRYPTION_KEY is not set: users' AI keys would be encrypted with a key derived from JWT_SECRET, so rotating the login secret would silently destroy them (openssl rand -base64 32)");
  else if (Buffer.from(master, "base64").length !== 32) errors.push("AI_KEY_ENCRYPTION_KEY must be 32 bytes, base64 (openssl rand -base64 32)");
  if (master && jwt && master === jwt) errors.push("AI_KEY_ENCRYPTION_KEY must differ from JWT_SECRET");

  const db = env.DATABASE_URL ?? "";
  if (!db) errors.push("DATABASE_URL is not set");
  else if (/orvia_dev_only/.test(db)) errors.push("DATABASE_URL still uses the development password (orvia_dev_only)");

  const hops = Number(env.PALMDECK_TRUST_PROXY ?? "0");
  if (!Number.isInteger(hops) || hops < 1) errors.push("PALMDECK_TRUST_PROXY must be at least 1: the server only runs behind an HTTPS reverse proxy, and without it every user shares the proxy's address (one rate-limit bucket for everyone)");

  if (env.PALMDECK_ALLOW_PRIVATE_AI_URLS === "1") errors.push("PALMDECK_ALLOW_PRIVATE_AI_URLS=1 lets users make the SERVER call internal addresses (SSRF); it is for local development only");

  if (env.PALMDECK_REGISTRATION !== "closed") warnings.push("Sign-up is open to anyone who finds this server. For a private server, create your accounts and then set PALMDECK_REGISTRATION=closed");
  if (!env.FCM_SERVICE_ACCOUNT_FILE) warnings.push("FCM_SERVICE_ACCOUNT_FILE is not set: no push notifications (approvals still work if the app is open)");
  if (env.PALMDECK_CORS_ORIGINS) warnings.push("PALMDECK_CORS_ORIGINS is set: only needed for the browser preview, phones do not need it");
  return { errors, warnings };
}
