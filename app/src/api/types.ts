export interface Tokens { token: string; refreshToken: string }

export interface Pc {
  id: string; name: string; access_level: "basic" | "standard" | "full";
  last_seen: string | null; revoked_at: string | null; online: boolean;
}

export type ProviderKind = "gemini" | "anthropic" | "openai";

export interface Preset {
  id: string; label: string; provider: ProviderKind; baseUrl?: string;
  suggestedModel: string; keyUrl: string; freeTier: boolean; note?: string;
}

export type AiStatus =
  | { connected: false }
  | { connected: true; provider: ProviderKind; model: string; baseUrl: string | null; keyHint: string };

export interface AiSettingsInput { provider: ProviderKind; model: string; baseUrl?: string; apiKey?: string }
