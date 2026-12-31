CREATE OR REPLACE FUNCTION auth_session_uid(p_device_id u64)
RETURNS u64
LANGUAGE sql
AS $$
  SELECT COALESCE(
    (SELECT uid FROM auth_session WHERE device_id = p_device_id AND ts > 0::u64 ORDER BY ts DESC, id DESC LIMIT 1),
    0::u64
  );
$$;
