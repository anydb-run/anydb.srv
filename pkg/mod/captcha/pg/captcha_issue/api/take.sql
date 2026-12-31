CREATE OR REPLACE FUNCTION captcha_issue_take(
  p_id hash16,
  p_device_id u64
) RETURNS TABLE(entropy BYTEA, elapsed_ms BIGINT)
LANGUAGE plpgsql
AS $$
DECLARE
  v_entropy hash32;
  v_issued_ms u64;
  v_now_ms BIGINT;
BEGIN
  v_now_ms := FLOOR(EXTRACT(EPOCH FROM clock_timestamp())::double precision * 1000.0)::BIGINT;
  DELETE FROM captcha_issue ci
  WHERE ci.id = p_id AND ci.device_id = COALESCE(p_device_id, 0::u64)
  RETURNING ci.entropy, ci.issued_ms INTO v_entropy, v_issued_ms;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT v_entropy::bytea, (v_now_ms - v_issued_ms::bigint);
END;
$$;
