CREATE OR REPLACE FUNCTION auth_session_exit_all(
  p_device_id u64,
  p_evt_id u64
) RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE auth_session
  SET ts = 0::u64, evt_id = p_evt_id
  WHERE device_id = p_device_id AND ts > 0::u64;
END;
$$;
