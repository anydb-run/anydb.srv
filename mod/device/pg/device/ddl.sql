CREATE SEQUENCE IF NOT EXISTS device_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS device (
  id u64 NOT NULL DEFAULT (nextval('device_id_seq')::u64) PRIMARY KEY,
  env_hash hash16 NOT NULL DEFAULT '\x00000000000000000000000000000000'::hash16,
  env_id u64 NOT NULL DEFAULT 0::u64,
  token hash32 NOT NULL
);

ALTER SEQUENCE device_id_seq OWNED BY device.id;

CREATE UNIQUE INDEX IF NOT EXISTS device_token_uidx
  ON device (token)
  INCLUDE (id, env_id, env_hash);
