// Decodes every PNG written by dump with jsQR (an independent, pure-JS decoder) and compares with what we meant to encode.
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import jsQR from "jsqr";

const dir = process.argv[2] ?? "out";
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
let ok = 0; const bad = [];
for (const c of manifest) {
  const png = PNG.sync.read(fs.readFileSync(path.join(dir, c.file)));
  const r = jsQR(new Uint8ClampedArray(png.data), png.width, png.height, { inversionAttempts: "dontInvert" });
  let text = r ? Buffer.from(r.binaryData).toString("utf8") : null;
  if (text === c.text) ok++; else bad.push({ file: c.file, version: c.version, len: Buffer.byteLength(c.text), got: text });
}
const versions = [...new Set(manifest.map((c) => c.version))].sort((a, b) => a - b);
console.log(`jsQR decoded ${ok}/${manifest.length} correctly; versions covered: ${versions.join(",")}`);
if (bad.length) { console.log("FAILED:", JSON.stringify(bad.slice(0, 10))); process.exit(1); }

// The terminal form: turn the half-block text back into pixels (what a phone camera would see on a dark terminal) and decode that too.
const rows = fs.readFileSync(path.join(dir, "console.txt"), "utf8").split("\n").filter((l) => l.length);
const S = 8, W = rows[0].length, H = rows.length * 2;
const px = new Uint8ClampedArray(W * S * H * S * 4).fill(255);
const set = (x, y, light) => { for (let dy = 0; dy < S; dy++) for (let dx = 0; dx < S; dx++) { const i = ((y * S + dy) * W * S + x * S + dx) * 4; px[i] = px[i + 1] = px[i + 2] = light ? 255 : 0; px[i + 3] = 255; } };
rows.forEach((row, r) => [...row].forEach((ch, x) => { set(x, r * 2, ch === "█" || ch === "▀"); set(x, r * 2 + 1, ch === "█" || ch === "▄"); }));
const link = manifest[manifest.length - 4].text;
const got = jsQR(px, W * S, H * S, { inversionAttempts: "dontInvert" });
console.log(`console text form: ${got && Buffer.from(got.binaryData).toString("utf8") === link ? "decoded correctly" : "FAILED"}`);
if (!got) process.exit(1);
