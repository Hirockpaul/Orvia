import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { audit } from "../audit.js";
import type { ConnectorRegistry } from "../connectors.js";
import type { Notifier } from "../push/notifier.js";
import { isFresh, parsePublicKey, verifySignature, wsMessage } from "../deviceauth.js";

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

// The PC proves it holds its device private key: it signs "orvia-ws-v1|<pcId>|<unix seconds>" and sends the
// signature in headers. Revoked PCs are refused even with a valid signature.
export const connectorRoutes: FastifyPluginAsync<{ pool: Pool; registry: ConnectorRegistry; notifier?: Notifier }> = async (app, { pool, registry, notifier }) => {
  app.get("/ws/connector", { websocket: true }, (socket, req) => {
    const pcId = z.string().uuid().safeParse((req.query as Record<string, string>).pcId);
    const ts = Number(req.headers["x-orvia-ts"]);
    const sig = String(req.headers["x-orvia-sig"] ?? "");

    // Attach handlers synchronously so early messages are never lost; they wait for auth to finish.
    let ready: Promise<boolean> = Promise.resolve(false);
    // Messages are handled strictly one at a time, in arrival order, so the audit log never records events out of order.
    let queue: Promise<void> = Promise.resolve();
    socket.on("message", (raw: Buffer) => {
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
      if (wasOurs) void audit(pool, { actor: `connector:${pcId.data}`, pcId: pcId.data, event: "connector.offline" }).catch(() => {});
    });

    ready = (async () => {
      if (!pcId.success || !isFresh(ts) || !sig) return fail(4401);
      const { rows } = await pool.query("SELECT device_pubkey, revoked_at FROM pcs WHERE id=$1", [pcId.data]);
      const key = rows[0]?.device_pubkey && parsePublicKey(rows[0].device_pubkey);
      // Unknown PC and bad signature look identical to the caller.
      if (!key || !verifySignature(key, wsMessage(pcId.data, ts), sig)) return fail(4401);
      if (rows[0].revoked_at) return fail(4403);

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
