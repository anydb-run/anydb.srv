CREATE OR REPLACE FUNCTION file_ref_add(
  p_uid u64,
  p_hash hash32,
  p_size u64,
  p_evt_id u64
) RETURNS u64
LANGUAGE plpgsql
AS $$
DECLARE
  v_id u64;
BEGIN
  UPDATE file_obj SET status = 1::u8 WHERE hash = p_hash AND status = 0::u8;
  INSERT INTO file_ref (uid, hash, size, evt_id)
  VALUES (p_uid, p_hash, p_size, p_evt_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
