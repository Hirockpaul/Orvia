import { generateSigningKey } from "../src/approvals.js";

// Prints a fresh approval signing key. Paste the private line into backend/.env. Never commit it.
const k = generateSigningKey();
console.log(`APPROVAL_SIGNING_KEY=${k.privateKeyB64}`);
console.error("(public key, safe to share:)", k.publicKeyB64);
