import { z } from "zod";
import { AiError, type AiProvider, type AiRequest } from "./provider.js";

const MAX_INPUT_CHARS = 4000;    // a goal is a sentence, not a document
const MAX_OUTPUT_CHARS = 20_000;
const MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,60}$/i; // goes into a URL path: no slashes, no query

const Response = z.object({
  candidates: z.array(z.object({
    finishReason: z.string().optional(),
    content: z.object({ parts: z.array(z.object({ text: z.string().optional() }).passthrough()).default([]) }).optional(),
  }).passthrough()).optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).passthrough().optional(),
}).passthrough();

export interface GeminiOptions {
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  baseUrl?: string;
  fetchImpl?: typeof fetch; // injectable so tests never touch the network
}

export class GeminiProvider implements AiProvider {
  readonly name = "gemini";
  private readonly key: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;
  private readonly doFetch: typeof fetch;

  constructor(o: GeminiOptions) {
    if (!o.apiKey.trim()) throw new AiError("not_configured");
    this.model = o.model ?? "gemini-2.5-flash";
    if (!MODEL_PATTERN.test(this.model)) throw new AiError("not_configured");
    this.key = o.apiKey.trim();
    this.timeoutMs = o.timeoutMs ?? 20_000;
    this.baseUrl = o.baseUrl ?? "https://generativelanguage.googleapis.com";
    this.doFetch = o.fetchImpl ?? fetch;
  }

  async generateJson(req: AiRequest): Promise<string> {
    const body = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: "user", parts: [{ text: req.user.slice(0, MAX_INPUT_CHARS) }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 2048, responseMimeType: "application/json" },
    };
    let res: Response;
    try {
      res = await this.doFetch(`${this.baseUrl}/v1beta/models/${this.model}:generateContent`, {
        method: "POST",
        // The key goes in a header, never in the URL, so it cannot end up in access logs or error messages.
        headers: { "content-type": "application/json", "x-goog-api-key": this.key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "error",
      });
    } catch (e) {
      throw new AiError(e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "timeout" : "provider_error");
    }
    if (res.status === 429) throw new AiError("rate_limited");
    if (!res.ok) throw new AiError("provider_error", res.status); // body deliberately ignored

    let json: unknown;
    try { json = await res.json(); } catch { throw new AiError("bad_response"); }
    const parsed = Response.safeParse(json);
    if (!parsed.success) throw new AiError("bad_response");
    if (parsed.data.promptFeedback?.blockReason) throw new AiError("blocked");
    const cand = parsed.data.candidates?.[0];
    if (!cand || (cand.finishReason && cand.finishReason !== "STOP")) {
      throw new AiError(cand?.finishReason === "SAFETY" ? "blocked" : "bad_response"); // e.g. MAX_TOKENS = cut-off JSON
    }
    const text = (cand.content?.parts ?? []).map((p) => p.text ?? "").join("");
    if (!text.trim() || text.length > MAX_OUTPUT_CHARS) throw new AiError("bad_response");
    return text;
  }
}
