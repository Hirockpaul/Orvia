-- Connector handshakes that were already used. Shared by every server process, so a copied handshake cannot be
-- replayed against a second server. Only a hash is stored (the signature itself is not needed again). Rows expire with the
-- 60 s signature window (kept for twice that) and are swept as new ones arrive.
CREATE TABLE used_handshakes (
  sig_hash   text PRIMARY KEY,                -- sha256 of the signature
  expires_at timestamptz NOT NULL
);
CREATE INDEX used_handshakes_expires ON used_handshakes (expires_at);
