import { createHash } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { audit } from "../audit.js";
import type { ConnectorRegistry } from "../connectors.js";
import type { Notifier } from "../push/notifier.js";
import { isFresh, parsePublicKey, SIGNATURE_WINDOW_SECONDS, verifySignature, wsMessage } from "../deviceauth.js";
import { perMinute } from "../limits.js";

const MAX_MESSAGES_PER_10S = 100;

// Events the PC reports on its own (watchers). Strict: unknown kinds or extra fields close the socket.
const WatchEventMsg = z.discriminatedUnion("kind", [
  z.object({
    type: z.literal("event"),
    kind: z.literal("download.finished"),
    data: z.object({
      name: z.string().min(1).max(255),
      size: z.number().int().min(0),
      ref: z.string().regex(/^f_[A-Za-z0-9]{16}$/),
    }).strict(),
  }).strict(),
  z.object({
    type: z.literal("event"),
    kind: z.literal("watch.timeout"),
    data: z.object({ waitedMinutes: z.number().int().min(1).max(720) }).strict(),
  }).strict(),
]);

const Msg = z.union([WatchEventMsg, z.discriminatedUnion("type", [
  z.object({ type: z.literal("heartbeat") }).strict(),
  z.object({
    type: z.literal("result"),
    stepId: z.string().uuid(),
    ok: z.boolean(),
    data: z.record(z.string(), z.unknown()).nullish(),
    error: z.string().max(100).nullish(),
  }).strict(),
])]);

// The PC proves it holds its device private key: it signs "palmdeck-ws-v1|<pcId>|<unix seconds>" and sends the
// signature in headers. Revoked PCs are refused even with a valid signature.
export const connectorRoutes: FastifyPluginAsync<{ pool: Pool; registry: ConnectorRegistry; notifier?: Notifier; rateLimitMax?: number }> = async (app, { pool, registry, notifier, rateLimitMax = 10 }) => {
  // A handshake that was already used cannot be used again. The PC signs a fresh one for every connection (ECDSA is randomised,
  // so even two connects in the same second differ); an identical signature can only be a copy. Only valid ones are remembered.
  // Kept in the database, not in memory, so it also holds when several server processes run side by side.
  const rememberHandshake = async (sig: string): Promise<boolean> => {
    const hash = createHash("sha256").update(sig).digest("hex");
    const r = await pool.query(
      `INSERT INTO used_handshakes(sig_hash, expires_at) VALUES ($1, now() + make_interval(secs => $2))
       ON CONFLICT (sig_hash) DO NOTHING RETURNING sig_hash`, [hash, 2 * SIGNATURE_WINDOW_SECONDS]);
    if (Math.random() < 0.05) void pool.query("DELETE FROM used_handshakes WHERE expires_at < now()").catch(() => {});   // cheap sweep
    return r.rows.length === 1;
  };

  // Throttled at the connection attempt (per address), so a flood of fake PCs cannot make us run a database lookup each time.
  app.get("/ws/connector", { websocket: true, ...perMinute(rateLimitMax * 6, { perUser: false }) }, (socket, req) => {
    const pcId = z.string().uuid().safeParse((req.query as Record<string, string>).pcId);
    const ts = Number(req.headers["x-palmdeck-ts"]);
    const sig = String(req.headers["x-palmdeck-sig"] ?? "");

    // Attach handlers synchronously so early messages are never lost; they wait for auth to finish.
    let ready: Promise<boolean> = Promise.resolve(false);
    // Messages are handled strictly one at a time, in arrival order, so the audit log never records events out of order.
    let queue: Promise<void> = Promise.resolve();
    // A connected PC sends a heartbeat every few seconds and an answer per command. Far more than that is a bug or an attack.
    let windowStart = Date.now(), inWindow = 0;
    socket.on("message", (raw: Buffer) => {
      if (Date.now() - windowStart > 10_000) { windowStart = Date.now(); inWindow = 0; }
      if (++inWindow > MAX_MESSAGES_PER_10S) { socket.close(4429, "too many messages"); return; }
      queue = queue.then(() => handle(raw)).catch(() => { /* a failing message must not block the next one */ });
    });
    const handle = async (raw: Buffer): Promise<void> => {
      if (!(await ready)) return;
      let parsed;
      try {
        parsed = Msg.safeParse(JSON.parse(raw.toString()));
      } catch {
        parsed = undefined;
      }
      if (!parsed?.success) {
        socket.close(4400, "bad message");
        return;
      }
      if (parsed.data.type === "result") {
        const { stepId, ok, data, error } = parsed.data;
        registry.settle(stepId, pcId.data!, { ok, data: data ?? undefined, error: error ?? undefined }); // ignored unless this PC owns that command
        return;
      }
      if (parsed.data.type === "event") {
        const ev = parsed.data;
        // Only a live, non-revoked PC gets here. The event is recorded; the phone push is added in step 4.2.
        await audit(pool, {
          actor: `connector:${pcId.data}`, pcId: pcId.data,
          event: ev.kind === "download.finished" ? "watch.download_finished" : "watch.timed_out",
          detail: ev.data,
        }).catch(() => {});
        void notifier?.watchEvent(pcId.data!, ev.kind);
        return;
      }
      await pool.query("UPDATE pcs SET last_seen=now() WHERE id=$1", [pcId.data!]);
      socket.send(JSON.stringify({ type: "ack" }));
    };
    socket.on("close", () => {
      if (!pcId.success) return;
      const wasOurs = registry.get(pcId.data) === socket;
      registry.remove(pcId.data, socket);
      // A PC whose account was just deleted is gone from the database: logging "offline" for it would put its id back in the log.
      if (wasOurs) void pool.query("SELECT 1 FROM pcs WHERE id=$1", [pcId.data])
        .then((r) => (r.rowCount ? audit(pool, { actor: `connector:${pcId.data}`, pcId: pcId.data, event: "connector.offline" }) : undefined))
        .catch(() => {});
    });

    ready = (async () => {
      if (!pcId.success || !isFresh(ts) || !sig) return fail(4401);
      const { rows } = await pool.query("SELECT device_pubkey, revoked_at FROM pcs WHERE id=$1", [pcId.data]);
      const key = rows[0]?.device_pubkey && parsePublicKey(rows[0].device_pubkey);
      // Unknown PC and bad signature look identical to the caller.
      if (!key || !verifySignature(key, wsMessage(pcId.data, ts), sig)) return fail(4401);
      if (rows[0].revoked_at) return fail(4403);
      if (!(await rememberHandshake(sig))) return fail(4401);          // a copy of an earlier handshake

      registry.add(pcId.data, socket);
      await pool.query("UPDATE pcs SET last_seen=now() WHERE id=$1", [pcId.data]);
      await audit(pool, { actor: `connector:${pcId.data}`, pcId: pcId.data, event: "connector.online" });
      return true;
    })();

    function fail(code: number) {
      socket.close(code, code === 4403 ? "revoked" : "unauthorized");
      return false;
    }
  });
};
