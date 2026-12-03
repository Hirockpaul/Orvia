// The phone sends passwords and tokens to this address, so it must be a place we trust to be private on the wire.
// Real servers: https only. Plain http is allowed only for development machines (emulator host, localhost, home LAN).

const DEV_HOST = /^(localhost|127\.0\.0\.1|10\.0\.2\.2|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[a-z0-9-]+\.local)$/i;

/** Returns the cleaned base URL ("https://host[:port]"), or null if it must not be used. */
export function normalizeServerUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text || text.length > 200) return null;
  let u: URL;
  try { u = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`); } catch { return null; }
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.pathname !== "/" && u.pathname !== "") return null;
  if (u.protocol === "https:") return u.origin;
  if (u.protocol === "http:" && DEV_HOST.test(u.hostname)) return u.origin;
  return null;
}
