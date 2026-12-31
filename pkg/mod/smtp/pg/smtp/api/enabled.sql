CREATE OR REPLACE FUNCTION smtp_enabled()
RETURNS TABLE(
  host TEXT,
  port u16,
  tls u8,
  account TEXT,
  pass BYTEA,
  sender TEXT,
  sender_name TEXT
)
LANGUAGE sql
AS $$
  SELECT host, port, tls, account, pass, sender, sender_name
  FROM smtp
  WHERE enabled = true
  ORDER BY priority ASC, id ASC;
$$;
