CREATE OR REPLACE FUNCTION smtp_rm(
  p_id u64,
  p_evt_id u64
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM smtp WHERE id = p_id;
  RETURN FOUND;
END;
$$;
