import { z } from "zod";
import { AiError, type AiProvider, type AiRequest } from "./provider.js";

const MAX_INPUT_CHARS = 4000, MAX_OUTPUT_CHARS = 20_000;
const MODEL = /^[\w.:\/@-]{1,100}$/;

const Res = z.object({
  choices: z.array(z.object({ finish_reason: z.string().nullish(), message: z.object({ content: z.string().nullish() }).passthrough() }).passthrough()).min(1),
}).passthrough();

/** Any OpenAI-compatible API: OpenAI, Groq, OpenRouter, Together, Ollama (/v1), LM Studio, ... */
export class OpenAiCompatProvider implements AiProvider {
  readonly name = "openai";
  constructor(private readonly o: { apiKey: string; model: string; baseUrl: string; fetchImpl: typeof fetch; timeoutMs?: number }) {
    if (!o.apiKey.trim() || !MODEL.test(o.model)) throw new AiError("not_configured");
  }

  async generateJson(req: AiRequest): Promise<string> {
    let res: Response;
    try {
      res = await this.o.fetchImpl(`${this.o.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.o.apiKey.trim()}` },
        body: JSON.stringify({
          model: this.o.model, temperature: 0, max_tokens: 2048, response_format: { type: "json_object" },
          messages: [{ role: "system", content: req.system }, { role: "user", content: req.user.slice(0, MAX_INPUT_CHARS) }],
        }),
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 20_000), redirect: "error",
      });
    } catch (e) {
      throw new AiError(e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "timeout" : "provider_error");
    }
    if (res.status === 429) throw new AiError("rate_limited");
    if (!res.ok) throw new AiError("provider_error", res.status);
    let json: unknown;
    try { json = await res.json(); } catch { throw new AiError("bad_response"); }
    const p = Res.safeParse(json);
    if (!p.success) throw new AiError("bad_response");
    const c = p.data.choices[0]!;
    if (c.finish_reason === "content_filter") throw new AiError("blocked");
    if (c.finish_reason && c.finish_reason !== "stop") throw new AiError("bad_response"); // "length" = cut-off JSON
    const text = c.message.content ?? "";
    if (!text.trim() || text.length > MAX_OUTPUT_CHARS) throw new AiError("bad_response");
    return text;
  }
}
