// Turns what the user scanned or typed into a pairing code, or says why not. Strict on purpose: a QR code is
// untrusted input (anyone can print one), so anything unexpected is refused instead of "made to work".

// Same alphabet as the server (no 0/O/1/I/L to avoid mix-ups when typing).
const CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

export type ParseResult =
  | { ok: true; code: string; server: string | null }
  | { ok: false; reason: "empty" | "not_palmdeck" | "bad_code" | "wrong_server" };

const origin = (s: string): string | null => { try { const u = new URL(s); return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null; } catch { return null; } };

/** Same cleanup the server applies to a typed code. */
export const normalizeCode = (s: string) => s.toUpperCase().replace(/[\s-]/g, "");

/**
 * @param text what the camera read, or what was typed
 * @param currentServer the server this phone is signed in to (already validated https / dev host)
 */
export function parsePairing(text: string, currentServer: string): ParseResult {
  const t = text.trim();
  if (!t) return { ok: false, reason: "empty" };
  if (t.length > 300) return { ok: false, reason: "not_palmdeck" };

  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) {                       // looks like a link
    let u: URL;
    try { u = new URL(t); } catch { return { ok: false, reason: "not_palmdeck" }; }
    if (u.protocol !== "palmdeck:" || u.hostname !== "pair" || u.username || u.password || (u.pathname !== "" && u.pathname !== "/") || u.hash)
      return { ok: false, reason: "not_palmdeck" };
    const params = [...u.searchParams.keys()];
    if (params.some((k) => k !== "code" && k !== "server") || u.searchParams.getAll("code").length !== 1 || u.searchParams.getAll("server").length > 1)
      return { ok: false, reason: "not_palmdeck" };
    const code = normalizeCode(u.searchParams.get("code") ?? "");
    if (!CODE.test(code)) return { ok: false, reason: "bad_code" };
    const sv = u.searchParams.get("server");
    if (sv !== null) {
      const o = origin(sv);
      if (!o || o !== origin(currentServer)) return { ok: false, reason: "wrong_server" };   // a PC set up for a different server
    }
    return { ok: true, code, server: sv === null ? null : origin(sv) };
  }

  const code = normalizeCode(t);                              // typed by hand, e.g. "abcd-2345"
  return CODE.test(code) ? { ok: true, code, server: null } : { ok: false, reason: "bad_code" };
}

export const PARSE_MESSAGES: Record<Exclude<ParseResult, { ok: true }>["reason"], string> = {
  empty: "Enter the code shown on your PC.",
  not_palmdeck: "That isn't a Palmdeck pairing code.",
  bad_code: "That code isn't valid. It has 8 letters and numbers, shown on your PC.",
  wrong_server: "This PC is set up for a different server than the one you're signed in to.",
};
