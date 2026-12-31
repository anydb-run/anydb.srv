CREATE OR REPLACE FUNCTION auth_contact_promote(
  p_uid u64,
  p_kind u8,
  p_val TEXT,
  p_evt_id u64
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM auth_contact WHERE uid = p_uid AND kind = p_kind AND val = p_val) THEN
    RETURN false;
  END IF;
  UPDATE auth_contact
  SET is_primary = (val = p_val), evt_id = p_evt_id
  WHERE uid = p_uid AND kind = p_kind;
  RETURN true;
END;
$$;
