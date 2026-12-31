CREATE SEQUENCE IF NOT EXISTS auth_contact_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS auth_contact (
  id u64 NOT NULL DEFAULT (nextval('auth_contact_id_seq')::u64) PRIMARY KEY,
  uid u64 NOT NULL REFERENCES auth_user(id),
  kind u8 NOT NULL,
  val TEXT NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT false,
  evt_id u64 NOT NULL REFERENCES evt(id)
);

ALTER SEQUENCE auth_contact_id_seq OWNED BY auth_contact.id;

CREATE UNIQUE INDEX IF NOT EXISTS auth_contact_kind_val_uidx
  ON auth_contact (kind, val);

CREATE INDEX IF NOT EXISTS auth_contact_uid_kind_idx
  ON auth_contact (uid, kind, is_primary DESC);
