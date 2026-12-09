import { z } from "zod";
import { AiError, type AiProvider, type AiRequest } from "./provider.js";

const MAX_INPUT_CHARS = 4000, MAX_OUTPUT_CHARS = 20_000;
const MODEL = /^[a-z0-9][a-z0-9._-]{0,80}$/i;

const Res = z.object({
  stop_reason: z.string().nullish(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough()),
}).passthrough();

export class AnthropicProvider implements AiProvider {
  readonly name = "anthropic";
  constructor(private readonly o: { apiKey: string; model?: string; fetchImpl?: typeof fetch; timeoutMs?: number; baseUrl?: string }) {
    if (!o.apiKey.trim() || !MODEL.test(o.model ?? "claude-haiku-5-5")) throw new AiError("not_configured");
  }

  async generateJson(req: AiRequest): Promise<string> {
    let res: Response;
    try {
      res = await (this.o.fetchImpl ?? fetch)(`${this.o.baseUrl ?? "https://api.anthropic.com"}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": this.o.apiKey.trim(), "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model: this.o.model ?? "claude-haiku-5-5", max_tokens: 2048, temperature: 0, system: req.system,
          messages: [{ role: "user", content: req.user.slice(0, MAX_INPUT_CHARS) }],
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
    if (p.data.stop_reason === "refusal") throw new AiError("blocked");
    if (p.data.stop_reason && p.data.stop_reason !== "end_turn" && p.data.stop_reason !== "stop_sequence") throw new AiError("bad_response"); // max_tokens = cut off
    const text = p.data.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
    if (!text.trim() || text.length > MAX_OUTPUT_CHARS) throw new AiError("bad_response");
    return text;
  }
}
