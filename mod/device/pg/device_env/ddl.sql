CREATE SEQUENCE IF NOT EXISTS device_env_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS device_env (
  env_hash hash16 NOT NULL,
  id u64 NOT NULL DEFAULT (nextval('device_env_id_seq')::u64) PRIMARY KEY,
  device_id u64 NOT NULL REFERENCES device(id),
  agent_id u64 NOT NULL REFERENCES agent(id),
  ts u64 NOT NULL DEFAULT (FLOOR(EXTRACT(EPOCH FROM now()))::BIGINT::u64),
  ip INET,
  tz TEXT NOT NULL DEFAULT '',
  lang TEXT NOT NULL DEFAULT ''
);

ALTER SEQUENCE device_env_id_seq OWNED BY device_env.id;

CREATE INDEX IF NOT EXISTS device_env_device_idx
  ON device_env (device_id, ts DESC, id DESC);
