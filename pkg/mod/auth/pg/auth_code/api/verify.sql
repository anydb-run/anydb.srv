CREATE OR REPLACE FUNCTION auth_code_verify(
  p_kind u8,
  p_target TEXT,
  p_purpose u8,
  p_hash hash32,
  p_max_retry INT
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
  v_code_hash hash32;
  v_expire_ts u64;
  v_retry u8;
  v_now BIGINT;
BEGIN
  SELECT code_hash, expire_ts, retry
  INTO v_code_hash, v_expire_ts, v_retry
  FROM auth_code
  WHERE kind = p_kind AND target = p_target AND purpose = p_purpose
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  v_now := FLOOR(EXTRACT(EPOCH FROM clock_timestamp()))::BIGINT;
  IF v_expire_ts::bigint < v_now OR v_retry::integer >= p_max_retry THEN
    DELETE FROM auth_code
    WHERE kind = p_kind AND target = p_target AND purpose = p_purpose;
    RETURN false;
  END IF;

  IF v_code_hash IS DISTINCT FROM p_hash THEN
    UPDATE auth_code
    SET retry = (v_retry::integer + 1)::u8
    WHERE kind = p_kind AND target = p_target AND purpose = p_purpose;
    RETURN false;
  END IF;

  DELETE FROM auth_code
  WHERE kind = p_kind AND target = p_target AND purpose = p_purpose;
  RETURN true;
END;
$$;
