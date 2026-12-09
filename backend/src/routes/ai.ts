import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { perMinute } from "../limits.js";
import type { KeyBox } from "../ai/keybox.js";
import { AiError } from "../ai/provider.js";
import { buildProvider, loadUserProvider, pingProvider, OPENAI_DEFAULT_URL, type AiFactoryOptions } from "../ai/user.js";
import { PRESETS } from "../ai/presets.js";
import { audit } from "../audit.js";

const Body = z.object({
  provider: z.enum(["gemini", "anthropic", "openai"]),
  model: z.string().trim().min(1).max(100),
  baseUrl: z.string().trim().max(200).optional(),   // only for provider "openai" (any OpenAI-compatible API)
  apiKey: z.string().trim().min(8).max(500).regex(/^[\x21-\x7e]+$/).optional(), // omit to keep the saved key (e.g. just change the model)
}).strict();

export const aiRoutes: FastifyPluginAsync<{ pool: Pool; box: KeyBox; factory: AiFactoryOptions; rateLimitMax: number }> = async (app, { pool, box, factory, rateLimitMax }) => {
  const limit = perMinute(Math.max(2, Math.floor(rateLimitMax / 2)));
  const readLimit = perMinute(rateLimitMax * 12);

  app.get("/ai/providers", { ...readLimit, onRequest: [app.authenticate] }, async () => ({ items: PRESETS }));

  // The key is NEVER returned: only whether one is saved, and its last 4 characters.
  app.get("/ai/settings", { ...readLimit, onRequest: [app.authenticate] }, async (req) => {
    const r = (await pool.query("SELECT provider, model, base_url, key_hint FROM ai_settings WHERE user_id=$1", [req.user.sub])).rows[0];
    return r ? { connected: true, provider: r.provider, model: r.model, baseUrl: r.base_url, keyHint: r.key_hint } : { connected: false };
  });

  app.put("/ai/settings", { ...limit, onRequest: [app.authenticate] }, async (req, reply) => {
    const b = Body.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: "invalid_settings" });
    const { provider, model } = b.data;
    if (provider !== "openai" && b.data.baseUrl) return reply.code(400).send({ error: "invalid_settings" });

    const existing = (await pool.query("SELECT key_enc FROM ai_settings WHERE user_id=$1", [req.user.sub])).rows[0];
    const apiKey = b.data.apiKey ?? (existing ? box.open(existing.key_enc, req.user.sub) : null);
    if (!apiKey) return reply.code(400).send({ error: "invalid_settings" });
    const baseUrl = provider === "openai" ? (b.data.baseUrl ?? OPENAI_DEFAULT_URL) : null;
    try { buildProvider({ provider, model, baseUrl, apiKey }, factory); }   // validates model name and URL (SSRF rules) before saving
    catch { return reply.code(400).send({ error: "invalid_settings" }); }

    await pool.query(
      `INSERT INTO ai_settings(user_id, provider, model, base_url, key_enc, key_hint) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id) DO UPDATE SET provider=$2, model=$3, base_url=$4, key_enc=$5, key_hint=$6, updated_at=now()`,
      [req.user.sub, provider, model, baseUrl, box.seal(apiKey, req.user.sub), apiKey.slice(-4)]);
    await audit(pool, { actor: req.user.sub, event: "ai.connected", detail: { provider, model, host: baseUrl ? new URL(baseUrl).host : undefined } }); // never the key
    return reply.code(204).send();
  });

  app.delete("/ai/settings", { ...limit, onRequest: [app.authenticate] }, async (req, reply) => {
    const r = await pool.query("DELETE FROM ai_settings WHERE user_id=$1 RETURNING provider", [req.user.sub]);
    if (r.rows[0]) await audit(pool, { actor: req.user.sub, event: "ai.disconnected", detail: { provider: r.rows[0].provider } });
    return reply.code(204).send();
  });

  // One tiny real call, so the app can say "connected" or "your key / URL / model does not work" right away.
  app.post("/ai/settings/test", { ...limit, onRequest: [app.authenticate] }, async (req, reply) => {
    const p = await loadUserProvider(pool, box, req.user.sub, factory);
    if (!p) return reply.code(409).send({ error: "not_connected" });
    try {
      await pingProvider(p);
      return { ok: true };
    } catch (e) {
      return reply.code(200).send({ ok: false, reason: e instanceof AiError ? e.code : "provider_error", ...(e instanceof AiError && e.httpStatus ? { httpStatus: e.httpStatus } : {}) });
    }
  });
};
