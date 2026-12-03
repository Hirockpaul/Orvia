-- Approval requests for risky single commands (the phone shows an Approve / Reject card).
-- The signed token the PC verifies is made at decision time, so no secret is stored here.
CREATE TABLE command_approvals (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pc_id      uuid NOT NULL REFERENCES pcs(id) ON DELETE CASCADE,
  action     text NOT NULL,
  args_json  jsonb NOT NULL,
  card_text  text NOT NULL,                       -- built from validated args, never from AI text
  state      text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected','used')),
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_cmd_approvals_user ON command_approvals(user_id, state, expires_at);
