-- Account deletion must remove a person's details from the audit log too (goal text, file names, the email on a failed
-- login), but the log must stay append-only for everything else. The one exception: inside the deletion transaction the
-- server sets orvia.erase_ids (the account's user id and PC ids) and orvia.erase_email; rows that match may be changed to
-- actor 'deleted' with no details and no PC id (nothing left to link them). The row itself (time, event) stays, so the log still shows that something happened.
-- DELETE stays blocked always, and any other UPDATE is refused exactly as before.
CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
DECLARE
  ids   text[] := string_to_array(NULLIF(current_setting('orvia.erase_ids', true), ''), ',');
  email text   := NULLIF(current_setting('orvia.erase_email', true), '');
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.id = OLD.id AND NEW.ts = OLD.ts AND NEW.event = OLD.event
     AND NEW.pc_id IS NULL
     AND NEW.actor = 'deleted' AND NEW.detail_json = '{}'::jsonb
     AND (
       (ids IS NOT NULL AND (OLD.actor = ANY(ids) OR OLD.pc_id::text = ANY(ids) OR (OLD.actor LIKE 'connector:%' AND substr(OLD.actor, 11) = ANY(ids))))
       OR (email IS NOT NULL AND OLD.detail_json->>'email' = email)
     )
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$ LANGUAGE plpgsql;
