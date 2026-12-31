CREATE OR REPLACE FUNCTION evt_kind_id(p_val TEXT)
RETURNS u64
LANGUAGE plpgsql
AS $$
DECLARE
  v_id u64;
BEGIN
  INSERT INTO evt_kind (val) VALUES (p_val) ON CONFLICT (val) DO NOTHING;
  SELECT id INTO v_id FROM evt_kind WHERE val = p_val LIMIT 1;
  RETURN v_id;
END;
$$;
