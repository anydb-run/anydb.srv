CREATE OR REPLACE FUNCTION captcha_token_consume(
  p_token hash32,
  p_device_id u64
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM captcha_token ct
  WHERE ct.token = p_token
    AND ct.device_id = COALESCE(p_device_id, 0::u64)
    AND ct.expire_ts >= FLOOR(EXTRACT(EPOCH FROM clock_timestamp()))::BIGINT::u64;
  RETURN FOUND;
END;
$$;
