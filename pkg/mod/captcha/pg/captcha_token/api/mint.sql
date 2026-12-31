CREATE OR REPLACE FUNCTION captcha_token_mint(
  p_token hash32,
  p_device_id u64,
  p_ttl_sec BIGINT,
  p_prune_limit INT
) RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM captcha_token
  WHERE token IN (
    SELECT ct.token FROM captcha_token ct
    WHERE ct.expire_ts < FLOOR(EXTRACT(EPOCH FROM clock_timestamp()))::BIGINT::u64
    LIMIT p_prune_limit
  );
  INSERT INTO captcha_token (token, device_id, expire_ts)
  VALUES (
    p_token,
    COALESCE(p_device_id, 0::u64),
    (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()))::BIGINT + p_ttl_sec)::u64
  );
END;
$$;
