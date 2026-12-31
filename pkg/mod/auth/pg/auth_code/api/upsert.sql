CREATE OR REPLACE FUNCTION auth_code_upsert(
  p_kind u8,
  p_target TEXT,
  p_purpose u8,
  p_hash hash32,
  p_ttl_sec BIGINT
) RETURNS VOID
LANGUAGE sql
AS $$
  INSERT INTO auth_code (kind, target, purpose, code_hash, expire_ts, retry)
  VALUES (
    p_kind,
    p_target,
    p_purpose,
    p_hash,
    (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()))::BIGINT + p_ttl_sec)::u64,
    0::u8
  )
  ON CONFLICT (kind, target, purpose) DO UPDATE
    SET code_hash = EXCLUDED.code_hash,
        expire_ts = EXCLUDED.expire_ts,
        retry = 0::u8;
$$;
