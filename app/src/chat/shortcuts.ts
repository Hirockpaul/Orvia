// Saved commands: the user's own words, kept on this phone only. Tapping one fills the message bar; it never sends or runs anything.

export const MAX_SHORTCUTS = 8;
export const MAX_LENGTH = 200;
const MAX_BYTES = 1800;   // phones' secure storage is meant for small values (about 2 KB)

const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, MAX_LENGTH);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function utf8Length(s: string): number {
  let n = 0;
  for (const ch of s) { const c = ch.codePointAt(0)!; n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; }
  return n;
}

/** Newest first, no repeats, never more than the limits (the oldest are dropped). */
export function addShortcut(list: string[], text: string): string[] {
  const t = clean(text);
  if (!t) return list;
  const next = [t, ...list.filter((x) => !same(x, t))].slice(0, MAX_SHORTCUTS);
  while (next.length > 1 && utf8Length(JSON.stringify(next)) > MAX_BYTES) next.pop();
  return next;
}

export const removeShortcut = (list: string[], text: string) => list.filter((x) => !same(x, text));
export const hasShortcut = (list: string[], text: string) => list.some((x) => same(x, clean(text)));

/** Whatever was stored, return only a safe list: anything unreadable is an empty list, never a crash. */
export function parseShortcuts(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === "string").reverse().reduce<string[]>(addShortcut, []);
  } catch { return []; }
}
