CREATE SEQUENCE IF NOT EXISTS smtp_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS smtp (
  id u64 NOT NULL DEFAULT (nextval('smtp_id_seq')::u64) PRIMARY KEY,
  host TEXT NOT NULL,
  port u16 NOT NULL DEFAULT 465::u16,
  tls u8 NOT NULL DEFAULT 1::u8,
  account TEXT NOT NULL DEFAULT '',
  pass BYTEA NOT NULL DEFAULT '\x'::bytea,
  sender TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  priority u16 NOT NULL DEFAULT 0::u16,
  enabled BOOLEAN NOT NULL DEFAULT true,
  evt_id u64 NOT NULL REFERENCES evt(id)
);

ALTER SEQUENCE smtp_id_seq OWNED BY smtp.id;

CREATE INDEX IF NOT EXISTS smtp_priority_idx ON smtp (enabled, priority, id);
