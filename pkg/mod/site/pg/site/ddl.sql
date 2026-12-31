CREATE SEQUENCE IF NOT EXISTS site_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS site (
  id u64 NOT NULL DEFAULT (nextval('site_id_seq')::u64) PRIMARY KEY,
  owner_id u64 NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  schema_name TEXT NOT NULL UNIQUE,
  status u8 NOT NULL DEFAULT 1::u8,
  evt_id u64 NOT NULL REFERENCES evt(id)
);

ALTER SEQUENCE site_id_seq OWNED BY site.id;

CREATE INDEX IF NOT EXISTS site_owner_idx
  ON site (owner_id, id DESC);
