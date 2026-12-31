CREATE OR REPLACE FUNCTION auth_session_enter(
  p_device_id u64,
  p_uid u64,
  p_via u8,
  p_now_ms u64,
  p_evt_id u64
) RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  v_cur_max u64;
  v_ts u64;
  v_name TEXT;
BEGIN
  SELECT COALESCE(MAX(ts), 0::u64) INTO v_cur_max
  FROM auth_session
  WHERE device_id = p_device_id;

  IF p_now_ms > v_cur_max THEN
    v_ts := p_now_ms;
  ELSE
    v_ts := (v_cur_max::bigint + 1)::u64;
  END IF;

  INSERT INTO auth_session (device_id, uid, via, ts, evt_id)
  VALUES (p_device_id, p_uid, p_via, v_ts, p_evt_id)
  ON CONFLICT (device_id, uid) DO UPDATE
    SET via = EXCLUDED.via,
        ts = EXCLUDED.ts,
        evt_id = EXCLUDED.evt_id;

  SELECT name INTO v_name FROM auth_user WHERE id = p_uid LIMIT 1;
  RETURN v_name;
END;
$$;
