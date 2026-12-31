CREATE OR REPLACE FUNCTION auth_user_profile(p_uid u64)
RETURNS TABLE(name TEXT, has_pwd BOOLEAN, contacts JSONB)
LANGUAGE sql
AS $$
  SELECT
    u.name,
    u.pwd_hash IS NOT NULL,
    COALESCE(
      (
        SELECT jsonb_agg(jsonb_build_array(c.kind::integer, c.val, c.is_primary) ORDER BY c.is_primary DESC, c.id ASC)
        FROM auth_contact c
        WHERE c.uid = u.id
      ),
      '[]'::jsonb
    )
  FROM auth_user u
  WHERE u.id = p_uid
  LIMIT 1;
$$;
