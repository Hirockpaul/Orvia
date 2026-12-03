import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

// Users choose the AI base URL, so the SERVER would fetch whatever they type. Without guards that is SSRF:
// "http://169.254.169.254/" (cloud metadata), "http://localhost:5433" (our own database), the LAN, etc.

function v4(ip: string): number[] | null {
  const p = ip.split(".").map(Number);
  return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null;
}

function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase().split("%")[0]!;
  const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) { const q = v4(tail[1]!); if (!q) return null; s = s.slice(0, -tail[1]!.length) + ((q[0]! << 8) | q[1]!).toString(16) + ":" + ((q[2]! << 8) | q[3]!).toString(16); }
  const [head, rest, extra] = s.split("::");
  if (extra !== undefined) return null;
  const a = head ? head.split(":") : [], b = rest ? rest.split(":") : [];
  const fill = rest === undefined ? 0 : 8 - a.length - b.length;
  if (fill < 0 || (rest === undefined && a.length !== 8)) return null;
  const groups = [...a, ...Array(fill).fill("0"), ...b].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/** True for anything that is not a normal public internet address. Unparseable input counts as private (fail closed). */
export function isPrivateIp(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, "");
  if (net.isIPv4(bare)) {
    const [a, b] = v4(bare)!;
    return a === 0 || a === 10 || a === 127 || (a === 100 && b! >= 64 && b! <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a! >= 224;
  }
  if (net.isIPv6(bare)) {
    const g = expandV6(bare);
    if (!g) return true;
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isPrivateIp(`${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`); // ::ffff:a.b.c.d
    if (g.every((x) => x === 0) || (g.slice(0, 7).every((x) => x === 0) && g[7] === 1)) return true;                                         // :: and ::1
    return (g[0]! & 0xfe00) === 0xfc00 || (g[0]! & 0xffc0) === 0xfe80 || (g[0]! & 0xff00) === 0xff00;                                        // fc00::/7, fe80::/10, ff00::/8
  }
  return true;
}

/** A normalised base URL, or null if it is not acceptable. */
export function validateBaseUrl(raw: string, allowPrivate = false): string | null {
  if (raw.length > 200) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.protocol !== "https:" && !(allowPrivate && u.protocol === "http:")) return null;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!host || host.endsWith(".")) return null;
  if (!allowPrivate && (net.isIP(host) ? isPrivateIp(host) : /^localhost$|\.localhost$|\.local$|\.internal$/i.test(host))) return null;
  return u.origin + u.pathname.replace(/\/+$/, "");
}

const MAX_BODY = 1_000_000;

/** fetch() for user-chosen hosts: re-checks the resolved address at connect time (defeats DNS tricks), no redirects, size cap. */
export function makeSafeFetch(allowPrivate = false): typeof fetch {
  const lookup = ((host: string, opts: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
    dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
      if (err) return cb(err);
      const list = addrs as dns.LookupAddress[];
      if (!allowPrivate && list.some((a) => isPrivateIp(a.address))) return cb(new Error("blocked_address"));
      if (opts.all) return cb(null, list);
      cb(null, list[0]!.address, list[0]!.family);
    });
  }) as unknown as net.LookupFunction;

  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (!validateBaseUrl(url.origin, allowPrivate)) throw new TypeError("blocked_url");
    const mod = url.protocol === "https:" ? https : http;
    return new Promise<Response>((resolve, reject) => {
      const req = mod.request(url, {
        method: init?.method ?? "GET", headers: init?.headers as Record<string, string>, lookup, signal: init?.signal ?? undefined,
      }, (res) => {
        const chunks: Buffer[] = []; let size = 0;
        res.on("data", (c: Buffer) => { size += c.length; if (size > MAX_BODY) req.destroy(new Error("too_big")); else chunks.push(c); });
        res.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 502 }))); // redirects are returned as-is, never followed
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end(init?.body as string | undefined);
    });
  }) as typeof fetch;
}
