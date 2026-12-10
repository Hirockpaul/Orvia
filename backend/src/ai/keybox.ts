import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Encrypts users' AI keys at rest (AES-256-GCM). The ciphertext is bound to the user id, so a row copied to another user
 * does not decrypt. The master key is AI_KEY_ENCRYPTION_KEY (base64, 32 bytes) or, if unset, derived from JWT_SECRET.
 * Changing that secret makes stored keys unreadable: users simply reconnect their AI.
 */
export class KeyBox {
  private readonly key: Buffer;
  constructor(o: { masterKeyB64?: string; jwtSecret: string }) {
    const given = o.masterKeyB64 ? Buffer.from(o.masterKeyB64, "base64") : null;
    if (given && given.length !== 32) throw new Error("AI_KEY_ENCRYPTION_KEY must be 32 bytes, base64");
    this.key = given ?? Buffer.from(hkdfSync("sha256", o.jwtSecret, "palmdeck-salt-v1", "palmdeck-ai-key-v1", 32));
  }

  seal(plain: string, userId: string): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    c.setAAD(Buffer.from(userId));
    const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), ct]);
  }

  /** null when the data was tampered with, belongs to someone else, or the master key changed. */
  open(blob: Buffer, userId: string): string | null {
    try {
      if (blob[0] !== 1 || blob.length < 30) return null;
      const d = createDecipheriv("aes-256-gcm", this.key, blob.subarray(1, 13));
      d.setAAD(Buffer.from(userId));
      d.setAuthTag(blob.subarray(13, 29));
      return Buffer.concat([d.update(blob.subarray(29)), d.final()]).toString("utf8");
    } catch { return null; }
  }
}
