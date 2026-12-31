CREATE OR REPLACE FUNCTION evt_list(
  p_uid u64,
  p_kind_id u64,
  p_before_id u64,
  p_limit INT
) RETURNS TABLE(
  id u64,
  kind TEXT,
  uid u64,
  op_id u64,
  ts u64,
  val JSONB,
  ip TEXT,
  agent TEXT
)
LANGUAGE sql
AS $$
  SELECT
    e.id,
    k.val,
    e.uid,
    e.op_id,
    e.ts,
    e.val,
    host(de.ip),
    a.val
  FROM evt e
  JOIN evt_kind k ON k.id = e.kind_id
  LEFT JOIN device_env de ON de.id = e.env_id
  LEFT JOIN agent a ON a.id = de.agent_id
  WHERE (p_uid IS NULL OR e.uid = p_uid)
    AND (p_kind_id IS NULL OR e.kind_id = p_kind_id)
    AND (p_before_id IS NULL OR e.id < p_before_id)
  ORDER BY e.id DESC
  LIMIT LEAST(200, GREATEST(1, COALESCE(p_limit, 50)));
$$;
