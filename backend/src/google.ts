import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface GoogleIdentity { sub: string; email: string }
export type GoogleVerifier = (idToken: string) => Promise<GoogleIdentity | null>;

const GOOGLE_KEYS = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

/**
 * Checks a Google ID token the way Google documents: signature (Google's published keys), issuer, audience (OUR client id,
 * so a token minted for another app is refused), expiry, and that Google itself verified the email. Returns null for anything
 * else. `keys` is injectable so tests can sign tokens with their own key instead of calling Google.
 */
export function makeGoogleVerifier(clientIds: string[], keys: JWTVerifyGetKey = createRemoteJWKSet(new URL(GOOGLE_KEYS))): GoogleVerifier {
  return async (idToken) => {
    if (clientIds.length === 0 || idToken.length > 4096) return null;
    try {
      const { payload } = await jwtVerify(idToken, keys, { issuer: ISSUERS, audience: clientIds, algorithms: ["RS256"], clockTolerance: 5 });
      const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
      if (payload.email_verified !== true || !email || typeof payload.sub !== "string") return null;
      return { sub: payload.sub, email };
    } catch { return null; }
  };
}

export const googleClientIdsFromEnv = (env: Record<string, string | undefined>) =>
  (env.PALMDECK_GOOGLE_CLIENT_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
