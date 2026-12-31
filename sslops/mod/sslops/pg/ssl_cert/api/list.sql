CREATE OR REPLACE FUNCTION ssl_cert_list(p_uid u64)
RETURNS TABLE(
  id u64,
  dns_id u64,
  domain TEXT,
  mode TEXT,
  stage TEXT,
  cert_version u64,
  fingerprint_sha256 TEXT,
  not_after_ms u64,
  last_err TEXT,
  updated_at u64
)
LANGUAGE sql
AS $$
  SELECT
    id,
    dns_id,
    domain,
    mode,
    stage,
    cert_version,
    fingerprint_sha256,
    not_after_ms,
    last_err,
    updated_at
  FROM ssl_cert
  WHERE uid = p_uid
  ORDER BY id DESC
  LIMIT 500;
$$;
