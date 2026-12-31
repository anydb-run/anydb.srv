-- @audit
CREATE OR REPLACE FUNCTION ssl_dns_save(
  p_uid u64,
  p_provider TEXT,
  p_label TEXT,
  p_cred_secret TEXT,
  p_key_hint TEXT,
  p_evt_id u64
) RETURNS u64
LANGUAGE plpgsql
AS $$
DECLARE
  v_id u64;
BEGIN
  INSERT INTO ssl_dns (uid, provider, label, cred_enc, key_hint, evt_id)
  VALUES (p_uid, p_provider, p_label, COALESCE(p_cred_secret, ''), COALESCE(p_key_hint, ''), p_evt_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
