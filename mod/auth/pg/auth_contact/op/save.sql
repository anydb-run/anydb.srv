CREATE OR REPLACE FUNCTION auth_contact_save(
  p_uid u64,
  p_kind u8,
  p_prev TEXT,
  p_next TEXT,
  p_evt_id u64
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
  v_existing u64;
  v_has_any BOOLEAN;
BEGIN
  SELECT uid INTO v_existing
  FROM auth_contact
  WHERE kind = p_kind AND val = p_next
  LIMIT 1;

  IF v_existing IS NOT NULL AND v_existing <> p_uid THEN
    RETURN false;
  END IF;

  IF p_prev IS NOT NULL AND p_prev <> '' THEN
    UPDATE auth_contact
    SET val = p_next, evt_id = p_evt_id
    WHERE uid = p_uid AND kind = p_kind AND val = p_prev;
    RETURN FOUND;
  END IF;

  SELECT EXISTS(SELECT 1 FROM auth_contact WHERE uid = p_uid AND kind = p_kind) INTO v_has_any;
  INSERT INTO auth_contact (uid, kind, val, is_primary, evt_id)
  VALUES (p_uid, p_kind, p_next, NOT v_has_any, p_evt_id);
  RETURN true;
END;
$$;
