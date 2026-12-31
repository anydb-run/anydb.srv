CREATE OR REPLACE FUNCTION smtp_update(
  p_id u64,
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
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE smtp
  SET host = p_host,
      port = p_port,
      tls = p_tls,
      account = p_account,
      pass = COALESCE(p_pass, pass),
      sender = p_sender,
      sender_name = p_sender_name,
      priority = p_priority,
      enabled = p_enabled,
      evt_id = p_evt_id
  WHERE id = p_id;
  RETURN FOUND;
END;
$$;
