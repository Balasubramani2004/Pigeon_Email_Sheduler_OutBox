CREATE TABLE IF NOT EXISTS users (
 id text PRIMARY KEY, name text NOT NULL, email text NOT NULL, avatar text,
 slack_hook text
);
CREATE TABLE IF NOT EXISTS sessions (
 digest text PRIMARY KEY, user_id text NOT NULL REFERENCES users, expires timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS batches (
 id uuid PRIMARY KEY, user_id text NOT NULL REFERENCES users, request_key uuid NOT NULL,
 payload_hash text NOT NULL, subject text NOT NULL, body text NOT NULL, sender text NOT NULL,
 gap_ms integer NOT NULL, hourly integer NOT NULL, UNIQUE(user_id,request_key)
);
CREATE TABLE IF NOT EXISTS emails (
 id bigserial PRIMARY KEY, batch_id uuid NOT NULL REFERENCES batches, recipient text NOT NULL,
 due timestamptz NOT NULL, status text NOT NULL DEFAULT 'scheduled', finished timestamptz,
 detail text, preview text, queued boolean NOT NULL DEFAULT false, revision integer NOT NULL DEFAULT 1,
 indexed integer NOT NULL DEFAULT 0, UNIQUE(batch_id,recipient)
);
CREATE INDEX IF NOT EXISTS pending_dispatch ON emails(due,id) WHERE NOT queued;
CREATE INDEX IF NOT EXISTS pending_index ON emails(id) WHERE indexed < revision;
CREATE TABLE IF NOT EXISTS gates (
 key text PRIMARY KEY, hour bigint NOT NULL DEFAULT 0, used integer NOT NULL DEFAULT 0,
 next_send timestamptz NOT NULL DEFAULT '-infinity'
);
CREATE TABLE IF NOT EXISTS alerts (
 id bigserial PRIMARY KEY, user_id text NOT NULL REFERENCES users, sender text NOT NULL,
 hour_window bigint NOT NULL, scope text NOT NULL, attempts integer NOT NULL DEFAULT 0,
 retry_at timestamptz NOT NULL DEFAULT now(), UNIQUE(user_id,sender,hour_window,scope)
);

ALTER TABLE batches ADD COLUMN IF NOT EXISTS title text;
ALTER TABLE batches ADD COLUMN IF NOT EXISTS created timestamptz DEFAULT now();
ALTER TABLE users ADD COLUMN IF NOT EXISTS alerts_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS lead_name text;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS generation integer NOT NULL DEFAULT 0;
ALTER TABLE emails ADD COLUMN IF NOT EXISTS retryable boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS delivery_events (
 id bigserial PRIMARY KEY, email_id bigint REFERENCES emails ON DELETE CASCADE,
 logged timestamptz DEFAULT clock_timestamp(), status text NOT NULL, due timestamptz
);
CREATE INDEX IF NOT EXISTS event_history ON delivery_events(email_id,id);
CREATE OR REPLACE FUNCTION record_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' OR NEW.status IS DISTINCT FROM OLD.status OR NEW.due IS DISTINCT FROM OLD.due THEN
   INSERT INTO delivery_events(email_id,status,due) VALUES(NEW.id,NEW.status,NEW.due);
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER delivery_change AFTER INSERT OR UPDATE OF status,due ON emails
FOR EACH ROW EXECUTE FUNCTION record_delivery();
