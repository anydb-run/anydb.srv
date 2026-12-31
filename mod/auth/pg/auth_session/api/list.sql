CREATE OR REPLACE FUNCTION auth_session_list(p_device_id u64)
RETURNS TABLE(uid u64, name TEXT, ts u64, via u8, account TEXT)
LANGUAGE sql
AS $$
  SELECT
    s.uid,
    u.name,
    s.ts,
    s.via,
    (SELECT c.val FROM auth_contact c WHERE c.uid = s.uid AND c.kind = s.via AND c.is_primary = true LIMIT 1)
  FROM auth_session s
  JOIN auth_user u ON u.id = s.uid
  WHERE s.device_id = p_device_id
  ORDER BY (s.ts > 0::u64) DESC, s.ts DESC, s.id DESC;
$$;
