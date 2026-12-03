import { GeminiProvider } from "./gemini.js";
import { AiError, type AiProvider } from "./provider.js";

export * from "./provider.js";
export { GeminiProvider } from "./gemini.js";

/** BYOK: the key comes from the environment only (never from a request, never committed). */
export function providerFromEnv(env: NodeJS.ProcessEnv = process.env): AiProvider {
  const which = (env.AI_PROVIDER ?? "gemini").toLowerCase();
  if (which !== "gemini") throw new AiError("not_configured"); // Groq/Ollama adapters come later
  return new GeminiProvider({ apiKey: env.GEMINI_API_KEY ?? "", model: env.GEMINI_MODEL || undefined });
}
