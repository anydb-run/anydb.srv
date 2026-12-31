CREATE OR REPLACE FUNCTION auth_contact_remove(
  p_uid u64,
  p_kind u8,
  p_val TEXT,
  p_evt_id u64
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM auth_contact
  WHERE uid = p_uid AND kind = p_kind AND val = p_val AND is_primary = false;
  RETURN FOUND;
END;
$$;
