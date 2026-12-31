CREATE OR REPLACE FUNCTION auth_login_read(
  p_kind u8,
  p_val TEXT
) RETURNS TABLE(uid u64, pwd_hash BYTEA)
LANGUAGE sql
AS $$
  SELECT u.id, u.pwd_hash
  FROM auth_contact c
  JOIN auth_user u ON u.id = c.uid
  WHERE c.kind = p_kind AND c.val = p_val
  LIMIT 1;
$$;
