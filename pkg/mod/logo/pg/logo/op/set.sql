CREATE OR REPLACE FUNCTION logo_set(
  p_uid u64,
  p_hash hash32,
  p_x u32,
  p_y u32,
  p_size u32,
  p_evt_id u64
) RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  v_status u8;
  v_mime TEXT;
BEGIN
  SELECT status, mime INTO v_status, v_mime FROM file_obj WHERE hash = p_hash LIMIT 1;
  IF NOT FOUND OR v_status <> 1::u8 THEN
    RAISE EXCEPTION 'Logo source image is not uploaded';
  END IF;
  IF v_mime NOT LIKE 'image/%' THEN
    RAISE EXCEPTION 'Logo source must be an image';
  END IF;
  INSERT INTO logo (uid, hash, x, y, size, evt_id)
  VALUES (p_uid, p_hash, p_x, p_y, p_size, p_evt_id)
  ON CONFLICT (uid) DO UPDATE
    SET hash = EXCLUDED.hash,
        x = EXCLUDED.x,
        y = EXCLUDED.y,
        size = EXCLUDED.size,
        evt_id = EXCLUDED.evt_id;
END;
$$;
