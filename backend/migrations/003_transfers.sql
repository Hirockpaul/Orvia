-- Short-lived file relay: a PC uploads a file the user asked for; the phone downloads it once it is ready.
-- v0.1 keeps bytes in Postgres (<= 25 MB, 1 hour). End-to-end encryption is planned (see SECURITY.md).
CREATE TABLE transfers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pc_id      uuid NOT NULL REFERENCES pcs(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  step_id    uuid NOT NULL UNIQUE,                 -- one upload per command
  name       text NOT NULL,
  size       integer NOT NULL CHECK (size >= 0 AND size <= 26214400),
  sha256     text NOT NULL,
  content    bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX idx_transfers_expires ON transfers(expires_at);
