CREATE SEQUENCE IF NOT EXISTS auth_user_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS auth_user (
  id u64 NOT NULL DEFAULT (nextval('auth_user_id_seq')::u64) PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  pwd_hash BYTEA,
  evt_id u64 NOT NULL REFERENCES evt(id)
);

ALTER SEQUENCE auth_user_id_seq OWNED BY auth_user.id;
