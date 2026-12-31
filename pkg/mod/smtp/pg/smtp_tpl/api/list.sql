CREATE OR REPLACE FUNCTION smtp_tpl_list()
RETURNS TABLE(tpl_key TEXT, lang TEXT, subject TEXT, body TEXT)
LANGUAGE sql
AS $$
  SELECT tpl_key, lang, subject, body
  FROM smtp_tpl
  ORDER BY tpl_key ASC, lang ASC;
$$;
