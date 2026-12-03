CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pcs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL,
  access_level  text NOT NULL DEFAULT 'basic' CHECK (access_level IN ('basic','standard','full')),
  device_pubkey text,
  last_seen     timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pairing_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pc_id      uuid NOT NULL REFERENCES pcs(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tasks (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pc_id      uuid NOT NULL REFERENCES pcs(id) ON DELETE CASCADE,
  goal_text  text NOT NULL,
  status     text NOT NULL DEFAULT 'planned'
             CHECK (status IN ('planned','running','awaiting_approval','done','failed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE task_steps (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id     uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  idx         int  NOT NULL,
  action      text NOT NULL,
  args_json   jsonb NOT NULL DEFAULT '{}',
  risk        text NOT NULL CHECK (risk IN ('safe','ask','never')),
  status      text NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending','awaiting_approval','running','done','failed','blocked')),
  result_json jsonb,
  UNIQUE (task_id, idx)
);

CREATE TABLE approvals (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  step_id    uuid NOT NULL REFERENCES task_steps(id) ON DELETE CASCADE,
  nonce      text NOT NULL UNIQUE,
  state      text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected','expired')),
  expires_at timestamptz NOT NULL,
  decided_at timestamptz
);

CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  ts          timestamptz NOT NULL DEFAULT now(),
  actor       text NOT NULL,
  pc_id       uuid,
  event       text NOT NULL,
  detail_json jsonb NOT NULL DEFAULT '{}'
);

-- audit_log is append-only: block UPDATE and DELETE
CREATE FUNCTION audit_log_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();

CREATE INDEX idx_pcs_user ON pcs(user_id);
CREATE INDEX idx_tasks_user ON tasks(user_id, created_at DESC);
CREATE INDEX idx_audit_pc ON audit_log(pc_id, ts DESC);
