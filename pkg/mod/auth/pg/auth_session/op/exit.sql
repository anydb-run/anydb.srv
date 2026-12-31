CREATE OR REPLACE FUNCTION auth_session_exit(
  p_device_id u64,
  p_uid u64,
  p_evt_id u64
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE auth_session
  SET ts = 0::u64, evt_id = p_evt_id
  WHERE device_id = p_device_id AND uid = p_uid;
  RETURN FOUND;
END;
$$;
