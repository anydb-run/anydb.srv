CREATE OR REPLACE FUNCTION evt_add(
  p_kind TEXT,
  p_uid u64,
  p_op_id u64,
  p_env_id u64,
  p_val JSONB
) RETURNS u64
LANGUAGE plpgsql
AS $$
DECLARE
  v_kind_id u64;
  v_id u64;
BEGIN
  v_kind_id := evt_kind_id(p_kind);
  INSERT INTO evt (kind_id, uid, op_id, env_id, val)
  VALUES (v_kind_id, COALESCE(p_uid, 0::u64), COALESCE(p_op_id, 0::u64), p_env_id, COALESCE(p_val, '{}'::jsonb))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
