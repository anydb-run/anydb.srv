CREATE OR REPLACE FUNCTION site_host_resolve(p_host TEXT)
RETURNS TABLE(schema_name TEXT, status u8, mod_li JSONB)
LANGUAGE sql
AS $$
  SELECT
    s.schema_name,
    s.status,
    COALESCE(
      (
        SELECT jsonb_agg(m.mod_name ORDER BY m.mod_name)
        FROM site_mod m
        WHERE m.site_id = s.id AND m.enabled = true
      ),
      '[]'::jsonb
    )
  FROM site_host h
  JOIN site s ON s.id = h.site_id
  WHERE h.host = p_host
  LIMIT 1;
$$;
