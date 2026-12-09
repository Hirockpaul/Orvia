// One small interface so the planner never depends on a specific AI vendor (Gemini now; Groq/Ollama later).
// AI output is UNTRUSTED text: callers must validate it (step 3.2) before using it.
export interface AiRequest {
  system: string; // our fixed instructions
  user: string;   // the owner's goal text
}

export type AiErrorCode = "not_configured" | "timeout" | "rate_limited" | "provider_error" | "bad_response" | "blocked";

/** Carries only a code. Never the provider's body, URL or key, so nothing sensitive can leak through logs. */
export class AiError extends Error {
  /** Only the provider's HTTP status number (401, 404 ...), never its body: safe to show the owner. */
  constructor(public readonly code: AiErrorCode, public readonly httpStatus?: number) {
    super(code);
    this.name = "AiError";
  }
}

export interface AiProvider {
  readonly name: string;
  /** Returns the model's raw JSON text. */
  generateJson(req: AiRequest): Promise<string>;
}
