CREATE OR REPLACE FUNCTION auth_session_select(
  p_device_id u64,
  p_uid u64,
  p_now_ms u64,
  p_evt_id u64
) RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  v_cur_ts u64;
  v_cur_max u64;
  v_ts u64;
  v_name TEXT;
BEGIN
  SELECT ts INTO v_cur_ts
  FROM auth_session
  WHERE device_id = p_device_id AND uid = p_uid;

  IF NOT FOUND OR v_cur_ts = 0::u64 THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(MAX(ts), 0::u64) INTO v_cur_max
  FROM auth_session
  WHERE device_id = p_device_id;

  IF p_now_ms > v_cur_max THEN
    v_ts := p_now_ms;
  ELSE
    v_ts := (v_cur_max::bigint + 1)::u64;
  END IF;

  UPDATE auth_session
  SET ts = v_ts, evt_id = p_evt_id
  WHERE device_id = p_device_id AND uid = p_uid;

  SELECT name INTO v_name FROM auth_user WHERE id = p_uid LIMIT 1;
  RETURN v_name;
END;
$$;
