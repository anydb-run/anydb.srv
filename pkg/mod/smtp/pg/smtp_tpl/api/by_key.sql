CREATE OR REPLACE FUNCTION smtp_tpl_by_key(p_tpl_key TEXT)
RETURNS TABLE(lang TEXT, subject TEXT, body TEXT)
LANGUAGE sql
AS $$
  SELECT lang, subject, body
  FROM smtp_tpl
  WHERE tpl_key = p_tpl_key;
$$;
