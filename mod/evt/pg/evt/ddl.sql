CREATE SEQUENCE IF NOT EXISTS evt_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS evt (
  id u64 NOT NULL DEFAULT (nextval('evt_id_seq')::u64) PRIMARY KEY,
  kind_id u64 NOT NULL REFERENCES evt_kind(id),
  uid u64 NOT NULL DEFAULT 0::u64,
  op_id u64 NOT NULL DEFAULT 0::u64,
  env_id u64 REFERENCES device_env(id),
  ts u64 NOT NULL DEFAULT (FLOOR(EXTRACT(EPOCH FROM now()))::BIGINT::u64),
  val JSONB NOT NULL DEFAULT '{}'::jsonb
);

ALTER SEQUENCE evt_id_seq OWNED BY evt.id;

CREATE INDEX IF NOT EXISTS evt_ts_idx
  ON evt (ts ASC, id ASC);

CREATE INDEX IF NOT EXISTS evt_uid_ts_idx
  ON evt (uid, ts DESC, id DESC);

CREATE INDEX IF NOT EXISTS evt_kind_ts_idx
  ON evt (kind_id, ts DESC, id DESC);

CREATE INDEX IF NOT EXISTS evt_op_ts_idx
  ON evt (op_id, ts DESC, id DESC)
  WHERE op_id > 0::u64;

CREATE INDEX IF NOT EXISTS evt_env_ts_idx
  ON evt (env_id, ts DESC, id DESC)
  WHERE env_id IS NOT NULL;
