CREATE SEQUENCE IF NOT EXISTS file_ref_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS file_ref (
  id u64 NOT NULL DEFAULT (nextval('file_ref_id_seq')::u64) PRIMARY KEY,
  uid u64 NOT NULL,
  hash hash32 NOT NULL REFERENCES file_obj(hash),
  size u64 NOT NULL,
  evt_id u64 NOT NULL REFERENCES evt(id)
);

ALTER SEQUENCE file_ref_id_seq OWNED BY file_ref.id;

CREATE INDEX IF NOT EXISTS file_ref_uid_idx
  ON file_ref (uid, id DESC);
