CREATE OR REPLACE FUNCTION logo_get(p_uid u64)
RETURNS TABLE(hash BYTEA, x u32, y u32, size u32)
LANGUAGE sql
AS $$
  SELECT hash::bytea, x, y, size FROM logo WHERE uid = p_uid LIMIT 1;
$$;
