CREATE SEQUENCE IF NOT EXISTS ssl_cert_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS ssl_cert (
  id u64 NOT NULL DEFAULT (nextval('ssl_cert_id_seq')::u64) PRIMARY KEY,
  uid u64 NOT NULL DEFAULT 0::u64,
  dns_id u64 NOT NULL DEFAULT 0::u64,
  domain TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'acme',
  stage TEXT NOT NULL DEFAULT 'pending',
  cert_version u64 NOT NULL DEFAULT 0::u64,
  fingerprint_sha256 TEXT NOT NULL DEFAULT '',
  not_after_ms u64 NOT NULL DEFAULT 0::u64,
  cert_pem TEXT NOT NULL DEFAULT '',
  key_enc TEXT NOT NULL DEFAULT '',
  last_err TEXT NOT NULL DEFAULT '',
  evt_id u64 NOT NULL REFERENCES evt(id),
  updated_at u64 NOT NULL DEFAULT (FLOOR(EXTRACT(EPOCH FROM now()))::BIGINT::u64)
);

ALTER SEQUENCE ssl_cert_id_seq OWNED BY ssl_cert.id;

CREATE UNIQUE INDEX IF NOT EXISTS ssl_cert_uid_domain_idx
  ON ssl_cert (uid, domain);
