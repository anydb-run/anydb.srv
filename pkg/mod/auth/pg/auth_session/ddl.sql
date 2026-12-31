CREATE SEQUENCE IF NOT EXISTS auth_session_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS auth_session (
  id u64 NOT NULL DEFAULT (nextval('auth_session_id_seq')::u64) PRIMARY KEY,
  device_id u64 NOT NULL REFERENCES device(id),
  uid u64 NOT NULL REFERENCES auth_user(id),
  via u8 NOT NULL,
  ts u64 NOT NULL DEFAULT (FLOOR(EXTRACT(EPOCH FROM now()))::BIGINT::u64),
  evt_id u64 NOT NULL REFERENCES evt(id)
);

ALTER SEQUENCE auth_session_id_seq OWNED BY auth_session.id;

CREATE UNIQUE INDEX IF NOT EXISTS auth_session_device_uid_uidx
  ON auth_session (device_id, uid);

CREATE INDEX IF NOT EXISTS auth_session_active_device_idx
  ON auth_session (device_id, ts DESC, id DESC)
  INCLUDE (uid)
  WHERE ts > 0::u64;
