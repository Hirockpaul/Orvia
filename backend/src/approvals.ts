import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import type { Step } from "./actions/schemas.js";

// An approval token proves: "this user tapped Approve for THIS action with THESE exact arguments on THIS PC".
// The PC verifies it with the server public key it pinned at pairing; it never trusts the backend's say-so.

export const approvalMessage = (pcId: string, stepId: string, action: string, argsCanon: string, nonce: string, exp: number) =>
  `palmdeck-approval-v1|${pcId}|${stepId}|${action}|${argsCanon}|${nonce}|${exp}`;

/** Fixed, field-ordered encoding of the arguments. The C# connector implements the same function (golden-vector tested). */
export function canonicalArgs(step: Step): string {
  switch (step.action) {
    case "system.lock": return "";
    case "system.shutdown": return `delaySeconds=${step.args.delaySeconds}`;
    case "app.close": return `processName=${step.args.processName}`;
    case "files.print": return `fileRef=${step.args.fileRef}`;
    case "files.delete": return `fileRefs=${step.args.fileRefs.join(",")}`;
    default: throw new Error(`no approval encoding for ${step.action}`);
  }
}

/** Text for the phone's approval card, built ONLY from validated arguments. */
export interface FileLabel { name: string; folder?: string; size?: number; modified?: string }

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** `files` = names of the files the refs point at, taken from the PC's own search result (shown as plain text, never as instructions). */
export function describeStep(step: Step, files?: FileLabel[]): string {
  switch (step.action) {
    case "system.lock": return "Lock this PC";
    case "system.shutdown": return step.args.delaySeconds === 0 ? "Shut down this PC now" : `Shut down this PC in ${step.args.delaySeconds} seconds`;
    case "app.close": return `Close the app "${step.args.processName}"`;
    case "files.print": {
      const f = files?.[0];
      return f ? `Print "${f.name}"${f.folder ? ` (in ${f.folder})` : ""} on the default printer` : "Print one file on the default printer";
    }
    case "files.delete": {
      if (files?.length === 1) {
        const f = files[0]!;
        const day = f.modified && /^\d{4}-\d{2}-\d{2}/.test(f.modified) ? f.modified.slice(0, 10) : undefined;   // plain date only: nothing free-form from the PC
        const facts = [f.folder ? `in ${f.folder}` : "", typeof f.size === "number" && f.size >= 0 ? formatSize(f.size) : "", day ? `modified ${day}` : ""].filter(Boolean).join(", ");
        return `Move "${f.name}"${facts ? ` (${facts})` : ""} to the Recycle Bin`;
      }
      return `Move ${step.args.fileRefs.length} file(s) to the Recycle Bin`;
    }
    default: return step.action;
  }
}

export interface SigningKeyPair { privateKeyB64: string; publicKeyB64: string }

export function generateSigningKey(): SigningKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privateKeyB64: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    publicKeyB64: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

export class ApprovalSigner {
  private key: KeyObject;
  readonly publicKeyB64: string;
  constructor(privateKeyB64: string) {
    this.key = createPrivateKey({ key: Buffer.from(privateKeyB64, "base64"), format: "der", type: "pkcs8" });
    this.publicKeyB64 = createPublicKey(this.key).export({ type: "spki", format: "der" }).toString("base64");
  }
  sign(message: string): string {
    return sign("sha256", Buffer.from(message), { key: this.key, dsaEncoding: "ieee-p1363" }).toString("base64");
  }
}
