-- Each user connects their own AI (BYOK) from the app. The key is stored encrypted (AES-256-GCM, bound to the user id)
-- and is never returned by any endpoint; only a short hint (last 4 characters) is kept for display.
CREATE TABLE ai_settings (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider   text NOT NULL CHECK (provider IN ('gemini','anthropic','openai')),  -- 'openai' = any OpenAI-compatible API
  model      text NOT NULL,
  base_url   text,
  key_enc    bytea NOT NULL,
  key_hint   text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
