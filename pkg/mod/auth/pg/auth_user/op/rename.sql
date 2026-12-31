CREATE OR REPLACE FUNCTION auth_user_rename(
  p_uid u64,
  p_name TEXT,
  p_evt_id u64
) RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE auth_user
  SET name = p_name, evt_id = p_evt_id
  WHERE id = p_uid;
END;
$$;
