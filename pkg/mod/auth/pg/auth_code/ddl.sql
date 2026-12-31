CREATE TABLE IF NOT EXISTS auth_code (
  kind u8 NOT NULL,
  target TEXT NOT NULL,
  purpose u8 NOT NULL,
  code_hash hash32 NOT NULL,
  expire_ts u64 NOT NULL,
  retry u8 NOT NULL DEFAULT 0::u8,
  PRIMARY KEY (kind, target, purpose)
);

CREATE INDEX IF NOT EXISTS auth_code_expire_idx
  ON auth_code (expire_ts ASC);
