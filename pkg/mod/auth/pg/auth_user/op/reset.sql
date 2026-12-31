CREATE OR REPLACE FUNCTION auth_user_pwd_set(
  p_uid u64,
  p_pwd_hash BYTEA,
  p_evt_id u64
) RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE auth_user
  SET pwd_hash = p_pwd_hash, evt_id = p_evt_id
  WHERE id = p_uid;
END;
$$;
