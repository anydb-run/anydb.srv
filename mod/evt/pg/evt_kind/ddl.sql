CREATE SEQUENCE IF NOT EXISTS evt_kind_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS evt_kind (
  id u64 NOT NULL DEFAULT (nextval('evt_kind_id_seq')::u64) PRIMARY KEY,
  val TEXT NOT NULL
);

ALTER SEQUENCE evt_kind_id_seq OWNED BY evt_kind.id;

CREATE UNIQUE INDEX IF NOT EXISTS evt_kind_val_uidx
  ON evt_kind (val)
  INCLUDE (id);
