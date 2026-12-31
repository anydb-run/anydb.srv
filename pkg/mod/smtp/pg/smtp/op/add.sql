CREATE OR REPLACE FUNCTION smtp_add(
  p_host TEXT,
  p_port u16,
  p_tls u8,
  p_account TEXT,
  p_pass BYTEA,
  p_sender TEXT,
  p_sender_name TEXT,
  p_priority u16,
  p_enabled BOOLEAN,
  p_evt_id u64
) RETURNS u64
LANGUAGE plpgsql
AS $$
DECLARE
  v_id u64;
BEGIN
  INSERT INTO smtp (host, port, tls, account, pass, sender, sender_name, priority, enabled, evt_id)
  VALUES (p_host, p_port, p_tls, p_account, p_pass, p_sender, p_sender_name, p_priority, p_enabled, p_evt_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
