CREATE OR REPLACE FUNCTION ssl_dns_list(p_uid u64)
RETURNS TABLE(
  id u64,
  provider TEXT,
  label TEXT,
  key_hint TEXT,
  status u8,
  last_check_at u64,
  last_err TEXT,
  created_at u64
)
LANGUAGE sql
AS $$
  SELECT id, provider, label, key_hint, status, last_check_at, last_err, created_at
  FROM ssl_dns
  WHERE uid = p_uid
  ORDER BY id DESC
  LIMIT 200;
$$;
