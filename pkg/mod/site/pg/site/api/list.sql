CREATE OR REPLACE FUNCTION site_list(p_owner_id u64)
RETURNS TABLE(
  id u64,
  name TEXT,
  schema_name TEXT,
  status u8,
  host_li JSONB,
  mod_li JSONB
)
LANGUAGE sql
AS $$
  SELECT
    s.id,
    s.name,
    s.schema_name,
    s.status,
    COALESCE(
      (SELECT jsonb_agg(h.host ORDER BY h.host) FROM site_host h WHERE h.site_id = s.id),
      '[]'::jsonb
    ),
    COALESCE(
      (SELECT jsonb_agg(m.mod_name ORDER BY m.mod_name) FROM site_mod m WHERE m.site_id = s.id AND m.enabled = true),
      '[]'::jsonb
    )
  FROM site s
  WHERE s.owner_id = p_owner_id
  ORDER BY s.id DESC;
$$;
