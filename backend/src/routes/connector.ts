import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { audit } from "../audit.js";
import type { ConnectorRegistry } from "../connectors.js";

const Msg = z.discriminatedUnion("type", [z.object({ type: z.literal("heartbeat") }).strict()]);

function keyMatches(given: string, expected: string) {
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// TEMPORARY auth (step 2.1): a shared dev key. Replaced by per-device keys at pairing (step 2.3).
export const connectorRoutes: FastifyPluginAsync<{ pool: Pool; registry: ConnectorRegistry; devKey: string }> = async (
  app, { pool, registry, devKey },
) => {
  app.get("/ws/connector", { websocket: true }, async (socket, req) => {
    const auth = req.headers.authorization ?? "";
    const pcId = z.string().uuid().safeParse((req.query as Record<string, string>).pcId);
    if (!auth.startsWith("Bearer ") || !keyMatches(auth.slice(7), devKey) || !pcId.success) {
      socket.close(4401, "unauthorized");
      return;
    }
    // Attach handlers synchronously so early messages are never lost; they wait for setup to finish.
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
      await pool.query("UPDATE pcs SET last_seen=now() WHERE id=$1", [pcId.data]);
      socket.send(JSON.stringify({ type: "ack" }));
    });
    socket.on("close", () => {
      registry.remove(pcId.data, socket);
      void audit(pool, { actor: `connector:${pcId.data}`, pcId: pcId.data, event: "connector.offline" }).catch(() => {});
    });

    ready = (async () => {
      const { rows } = await pool.query("SELECT id, revoked_at FROM pcs WHERE id=$1", [pcId.data]);
      if (!rows[0] || rows[0].revoked_at) {
        socket.close(4403, "unknown or revoked pc");
        return false;
      }
      registry.add(pcId.data, socket);
      await pool.query("UPDATE pcs SET last_seen=now() WHERE id=$1", [pcId.data]);
      await audit(pool, { actor: `connector:${pcId.data}`, pcId: pcId.data, event: "connector.online" });
      return true;
    })();
  });
};
