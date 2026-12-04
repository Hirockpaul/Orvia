import type { Approval } from "../api/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** Keep only well-formed items; anything odd from the server is dropped, never shown. Card text is capped. */
export function parseApprovals(raw: unknown): Approval[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    if (!r || typeof r !== "object") return [];
    const { id, pc_id, action, card, expires_at } = r as Record<string, unknown>;
    const exp = typeof expires_at === "string" ? Date.parse(expires_at) : NaN;
    if (!isUuid(id) || !isUuid(pc_id) || typeof action !== "string" || typeof card !== "string" || Number.isNaN(exp)) return [];
    return [{ id, pcId: pc_id, action, card: card.slice(0, 300), expiresAt: exp }];
  });
}

export const isExpired = (a: Approval, now = Date.now()) => a.expiresAt <= now;
export const active = (list: Approval[], now = Date.now()) => list.filter((a) => !isExpired(a, now));

export function timeLeft(a: Approval, now = Date.now()): string {
  const s = Math.max(0, Math.floor((a.expiresAt - now) / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} min left` : `${s} s left`;
}

/** Actions that are hard to undo get an extra "are you sure" before Allow. */
export const needsExtraConfirm = (action: string) => action === "system.shutdown" || action === "files.delete";

/**
 * What to open when a notification is tapped. The notification is untrusted text from outside the app:
 * we only take a well-formed approval id from it and then re-read the real approval from the server.
 */
export function tapTarget(data: unknown): { approvalId: string } | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  return d.type === "approval" && isUuid(d.approvalId) ? { approvalId: d.approvalId } : null;
}

const DECIDE_ERR: Record<string, string> = {
  conflict: "That approval already ended (expired, answered, or the PC is offline).",
  not_found: "That approval no longer exists.",
};
export const decideError = (code: unknown, fallback: string) => (typeof code === "string" && DECIDE_ERR[code]) || fallback;
