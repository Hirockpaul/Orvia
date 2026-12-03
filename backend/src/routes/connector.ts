import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { audit } from "../audit.js";
import type { ConnectorRegistry } from "../connectors.js";
import { isFresh, parsePublicKey, verifySignature, wsMessage } from "../deviceauth.js";

const Msg = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heartbeat") }).strict(),
  z.object({
    type: z.literal("result"),
    stepId: z.string().uuid(),
    ok: z.boolean(),
    data: z.record(z.string(), z.unknown()).nullish(),
    error: z.string().max(100).nullish(),
  }).strict(),
]);

// The PC proves it holds its device private key: it signs "orvia-ws-v1|<pcId>|<unix seconds>" and sends the
// signature in headers. Revoked PCs are refused even with a valid signature.
export const connectorRoutes: FastifyPluginAsync<{ pool: Pool; registry: ConnectorRegistry }> = async (app, { pool, registry }) => {
  app.get("/ws/connector", { websocket: true }, (socket, req) => {
    const pcId = z.string().uuid().safeParse((req.query as Record<string, string>).pcId);
    const ts = Number(req.headers["x-orvia-ts"]);
    const sig = String(req.headers["x-orvia-sig"] ?? "");

    // Attach handlers synchronously so early messages are never lost; they wait for auth to finish.
    let ready: Promise<boolean> = Promise.resolve(false);
    socket.on("message", async (raw: Buffer) => {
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
      await pool.query("UPDATE pcs SET last_seen=now() WHERE id=$1", [pcId.data!]);
      socket.send(JSON.stringify({ type: "ack" }));
    });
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
