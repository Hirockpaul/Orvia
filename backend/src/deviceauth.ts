import { createHmac, createPublicKey, randomInt, verify, type KeyObject } from "node:crypto";

// Device keys are ECDSA P-256 (.NET has no Ed25519). Signatures are IEEE-P1363 (r||s), .NET's default.

export function parsePublicKey(spkiBase64: string): KeyObject | null {
  try {
    const key = createPublicKey({ key: Buffer.from(spkiBase64, "base64"), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
    return key;
  } catch {
    return null;
  }
}

export function verifySignature(key: KeyObject, message: string, sigBase64: string): boolean {
  try {
    return verify("sha256", Buffer.from(message), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sigBase64, "base64"));
  } catch {
    return false;
  }
}

// Timestamps are unix seconds. A short window limits replay of a captured signature.
export const SIGNATURE_WINDOW_SECONDS = 60;
export function isFresh(ts: number, nowMs = Date.now()): boolean {
  return Number.isInteger(ts) && Math.abs(nowMs / 1000 - ts) <= SIGNATURE_WINDOW_SECONDS;
}

// Messages are domain-separated so a signature for one purpose can never be reused for another.
export const pairMessage = (pairingId: string, action: "poll" | "allow" | "deny", ts: number, level = "") =>
  `palmdeck-pair-v1|${pairingId}|${action}|${ts}|${level}`;
export const uploadMessage = (pcId: string, ts: number, stepId: string, sha256: string, size: number) =>
  `palmdeck-upload-v1|${pcId}|${ts}|${stepId}|${sha256}|${size}`;
export const wsMessage = (pcId: string, ts: number) => `palmdeck-ws-v1|${pcId}|${ts}`;

// No I, L, O, 0, 1: easy to read aloud and type. 8 chars of 31 ≈ 39.6 bits; protected by expiry,
// single use and rate limits.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function generateCode(length = 8): string {
  return Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
}
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "");
}
export function hashCode(code: string, secret: string): string {
  return createHmac("sha256", `pairing-code:${secret}`).update(normalizeCode(code)).digest("hex");
}
