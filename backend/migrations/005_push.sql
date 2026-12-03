-- Phone push tokens (FCM). One row per phone install; a token belongs to exactly one user at a time.
CREATE TABLE push_devices (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token      text NOT NULL UNIQUE,
  platform   text NOT NULL DEFAULT 'android' CHECK (platform IN ('android')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_push_user ON push_devices(user_id);
