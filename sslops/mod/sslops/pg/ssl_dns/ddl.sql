CREATE SEQUENCE IF NOT EXISTS ssl_dns_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS ssl_dns (
  id u64 NOT NULL DEFAULT (nextval('ssl_dns_id_seq')::u64) PRIMARY KEY,
  uid u64 NOT NULL DEFAULT 0::u64,
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  cred_enc TEXT NOT NULL DEFAULT '',
  key_hint TEXT NOT NULL DEFAULT '',
  status u8 NOT NULL DEFAULT 1::u8,
  last_check_at u64 NOT NULL DEFAULT 0::u64,
  last_err TEXT NOT NULL DEFAULT '',
  evt_id u64 NOT NULL REFERENCES evt(id),
  created_at u64 NOT NULL DEFAULT (FLOOR(EXTRACT(EPOCH FROM now()))::BIGINT::u64)
);

ALTER SEQUENCE ssl_dns_id_seq OWNED BY ssl_dns.id;

CREATE INDEX IF NOT EXISTS ssl_dns_uid_idx
  ON ssl_dns (uid, id DESC);
