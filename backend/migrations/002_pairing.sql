-- Pairing redesign: a pairing starts BEFORE the PC row exists, so pairing_codes no longer needs pc_id up front.
-- (Table was unused until this step.)
DROP TABLE pairing_codes;

CREATE TABLE pairing_codes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash     text NOT NULL UNIQUE,            -- HMAC of the one-time code; the code itself is never stored
  device_pubkey text NOT NULL,                   -- ECDSA P-256 SPKI (base64) generated on the PC
  pc_name       text NOT NULL,
  expires_at    timestamptz NOT NULL,
  claimed_by    uuid REFERENCES users(id) ON DELETE CASCADE,
  claimed_at    timestamptz,
  finished_at   timestamptz,                     -- set exactly once: allowed or denied
  outcome       text CHECK (outcome IN ('allowed','denied')),
  pc_id         uuid REFERENCES pcs(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_pairing_expires ON pairing_codes(expires_at);

-- a PC's device key must be unique
CREATE UNIQUE INDEX idx_pcs_pubkey ON pcs(device_pubkey) WHERE device_pubkey IS NOT NULL;
