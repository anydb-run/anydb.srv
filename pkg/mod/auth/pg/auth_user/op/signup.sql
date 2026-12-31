CREATE OR REPLACE FUNCTION auth_user_signup(
  p_name TEXT,
  p_pwd_hash BYTEA,
  p_kind u8,
  p_val TEXT,
  p_evt_id u64
) RETURNS u64
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid u64;
BEGIN
  INSERT INTO auth_user (name, pwd_hash, evt_id)
  VALUES (p_name, p_pwd_hash, p_evt_id)
  RETURNING id INTO v_uid;

  INSERT INTO auth_contact (uid, kind, val, is_primary, evt_id)
  VALUES (v_uid, p_kind, p_val, true, p_evt_id);

  RETURN v_uid;
END;
$$;
