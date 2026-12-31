-- @audit
CREATE OR REPLACE FUNCTION ssl_worker_rm(
  p_id u64,
  p_uid u64,
  p_evt_id u64
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
  v_hit u64;
BEGIN
  DELETE FROM ssl_worker
  WHERE id = p_id AND uid = p_uid
  RETURNING id INTO v_hit;
  RETURN v_hit IS NOT NULL;
END;
$$;
