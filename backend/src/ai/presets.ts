// What the app shows in its "Connect an AI" picker. Model names are only suggestions (providers rename models often);
// the user can type any model their account supports. "freeTier" means the provider has offered a free plan: limits change, check theirs.
export interface Preset { id: string; label: string; provider: "gemini" | "anthropic" | "openai"; baseUrl?: string; suggestedModel: string; keyUrl: string; freeTier: boolean; note?: string }

export const PRESETS: Preset[] = [
  { id: "gemini", label: "Google Gemini", provider: "gemini", suggestedModel: "gemini-2.5-flash", keyUrl: "https://aistudio.google.com/apikey", freeTier: true },
  { id: "groq", label: "Groq", provider: "openai", baseUrl: "https://api.groq.com/openai/v1", suggestedModel: "llama-3.3-70b-versatile", keyUrl: "https://console.groq.com/keys", freeTier: true },
  { id: "openrouter", label: "OpenRouter", provider: "openai", baseUrl: "https://openrouter.ai/api/v1", suggestedModel: "meta-llama/llama-3.3-70b-instruct:free", keyUrl: "https://openrouter.ai/keys", freeTier: true, note: "Has some free models." },
  { id: "openai", label: "OpenAI (GPT)", provider: "openai", baseUrl: "https://api.openai.com/v1", suggestedModel: "gpt-4o-mini", keyUrl: "https://platform.openai.com/api-keys", freeTier: false, note: "API use is paid; a ChatGPT subscription does not include an API key." },
  { id: "anthropic", label: "Anthropic (Claude)", provider: "anthropic", suggestedModel: "claude-haiku-5-5", keyUrl: "https://console.anthropic.com/settings/keys", freeTier: false, note: "API use is paid; a Claude.ai subscription does not include an API key." },
  { id: "custom", label: "Other OpenAI-compatible API", provider: "openai", suggestedModel: "", keyUrl: "", freeTier: false, note: "Any service with an OpenAI-style /chat/completions API. Must be a public https URL." },
];
