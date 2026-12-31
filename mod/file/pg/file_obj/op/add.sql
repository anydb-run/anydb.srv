CREATE OR REPLACE FUNCTION file_obj_add(
  p_hash hash32,
  p_size u64,
  p_mime TEXT,
  p_evt_id u64
) RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO file_obj (hash, size, mime, status, evt_id)
  VALUES (p_hash, p_size, p_mime, 0::u8, p_evt_id)
  ON CONFLICT (hash) DO NOTHING;
END;
$$;
