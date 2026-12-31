CREATE OR REPLACE FUNCTION smtp_tpl_set(
  p_tpl_key TEXT,
  p_lang TEXT,
  p_subject TEXT,
  p_body TEXT,
  p_evt_id u64
) RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO smtp_tpl (tpl_key, lang, subject, body, evt_id)
  VALUES (p_tpl_key, p_lang, p_subject, p_body, p_evt_id)
  ON CONFLICT (tpl_key, lang) DO UPDATE
    SET subject = EXCLUDED.subject,
        body = EXCLUDED.body,
        evt_id = EXCLUDED.evt_id;
END;
$$;
