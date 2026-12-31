CREATE OR REPLACE FUNCTION smtp_list()
RETURNS TABLE(
  id u64,
  host TEXT,
  port u16,
  tls u8,
  account TEXT,
  has_pass BOOLEAN,
  sender TEXT,
  sender_name TEXT,
  priority u16,
  enabled BOOLEAN
)
LANGUAGE sql
AS $$
  SELECT
    id,
    host,
    port,
    tls,
    account,
    octet_length(pass) > 0,
    sender,
    sender_name,
    priority,
    enabled
  FROM smtp
  ORDER BY priority ASC, id ASC;
$$;
