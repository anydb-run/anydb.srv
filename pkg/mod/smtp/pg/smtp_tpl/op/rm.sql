CREATE OR REPLACE FUNCTION smtp_tpl_rm(
  p_tpl_key TEXT,
  p_lang TEXT,
  p_evt_id u64
) RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM smtp_tpl WHERE tpl_key = p_tpl_key AND lang = p_lang;
END;
$$;
