import type { Pool } from "pg";
import { audit } from "../audit.js";
import type { PushMessage, PushSender } from "./sender.js";

/**
 * Turns server events into phone notifications. Fire-and-forget: it never throws and never blocks the caller.
 * PRIVACY: Google sees every push, so messages carry only what the owner already approved/validated (an approval card
 * from validated args) or generic text. File names, paths and file contents are never put in a notification.
 */
export class Notifier {
  constructor(private readonly pool: Pool, private readonly sender: PushSender) {}

  async toUser(userId: string, msg: PushMessage, pcId?: string): Promise<number> {
    try {
      const { rows } = await this.pool.query("SELECT id, token FROM push_devices WHERE user_id=$1", [userId]);
      let sent = 0;
      for (const d of rows) {
        const out = await this.sender.send(d.token, msg).catch(() => "error" as const);
        if (out === "ok") sent++;
        else if (out === "invalid_token") await this.pool.query("DELETE FROM push_devices WHERE id=$1", [d.id]);
      }
      if (rows.length > 0) await audit(this.pool, { actor: "system", pcId: pcId ?? null, event: sent > 0 ? "push.sent" : "push.failed", detail: { type: msg.data.type, devices: rows.length, delivered: sent } });
      return sent;
    } catch { return 0; }
  }

  approvalNeeded(userId: string, pcId: string, approvalId: string, card: string) {
    void this.toUser(userId, { title: "Approval needed", body: card, data: { type: "approval", approvalId, pcId } }, pcId);
  }

  async watchEvent(pcId: string, kind: "download.finished" | "watch.timeout") {
    try {
      const { rows } = await this.pool.query("SELECT user_id, name FROM pcs WHERE id=$1", [pcId]);
      if (!rows[0]) return;
      const name = String(rows[0].name).slice(0, 60);
      const finished = kind === "download.finished";
      void this.toUser(rows[0].user_id, {
        title: finished ? "Download finished" : "Download watch ended",
        body: finished ? `A download finished on ${name}.` : `No download finished on ${name} in time.`, // no file name on purpose
        data: { type: finished ? "download_finished" : "watch_timeout", pcId },
      }, pcId);
    } catch { /* notifications are best effort */ }
  }
}
