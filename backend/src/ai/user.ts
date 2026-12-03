import type { Pool } from "pg";
import { AnthropicProvider } from "./anthropic.js";
import { GeminiProvider } from "./gemini.js";
import type { KeyBox } from "./keybox.js";
import { OpenAiCompatProvider } from "./openai.js";
import { AiError, type AiProvider } from "./provider.js";
import { makeSafeFetch, validateBaseUrl } from "./ssrf.js";

export type ProviderKind = "gemini" | "anthropic" | "openai";
export const OPENAI_DEFAULT_URL = "https://api.openai.com/v1";

export interface AiSettings { provider: ProviderKind; model: string; baseUrl: string | null; apiKey: string }

export interface AiFactoryOptions { allowPrivate?: boolean; fetchImpl?: typeof fetch /* tests */ }

/** Builds a provider from validated settings. Throws AiError("not_configured") if anything is unacceptable. */
export function buildProvider(s: AiSettings, o: AiFactoryOptions = {}): AiProvider {
  switch (s.provider) {
    case "gemini": return new GeminiProvider({ apiKey: s.apiKey, model: s.model, fetchImpl: o.fetchImpl });
    case "anthropic": return new AnthropicProvider({ apiKey: s.apiKey, model: s.model, fetchImpl: o.fetchImpl });
    case "openai": {
      const base = validateBaseUrl(s.baseUrl ?? OPENAI_DEFAULT_URL, o.allowPrivate);
      if (!base) throw new AiError("not_configured");
      return new OpenAiCompatProvider({ apiKey: s.apiKey, model: s.model, baseUrl: base, fetchImpl: o.fetchImpl ?? makeSafeFetch(o.allowPrivate) });
    }
  }
}

export async function loadUserProvider(pool: Pool, box: KeyBox, userId: string, o: AiFactoryOptions): Promise<AiProvider | null> {
  const r = (await pool.query("SELECT provider, model, base_url, key_enc FROM ai_settings WHERE user_id=$1", [userId])).rows[0];
  if (!r) return null;
  const apiKey = box.open(r.key_enc, userId);
  if (!apiKey) return null;               // unreadable (master key changed): the user must reconnect
  try { return buildProvider({ provider: r.provider, model: r.model, baseUrl: r.base_url, apiKey }, o); } catch { return null; }
}

/** Connection check: fixed text only, no user data. Throws AiError on failure. */
export async function pingProvider(p: AiProvider): Promise<void> {
  await p.generateJson({ system: 'Reply with exactly this JSON and nothing else: {"unsupported":true}', user: "ping" });
}
