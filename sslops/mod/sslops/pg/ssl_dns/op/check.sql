-- @audit
CREATE OR REPLACE FUNCTION ssl_dns_check(
  p_id u64,
  p_uid u64,
  p_status u8,
  p_check_at u64,
  p_err TEXT,
  p_evt_id u64
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
  v_hit u64;
BEGIN
  UPDATE ssl_dns
  SET
    status = p_status,
    last_check_at = p_check_at,
    last_err = COALESCE(p_err, ''),
    evt_id = p_evt_id
  WHERE id = p_id AND uid = p_uid
  RETURNING id INTO v_hit;
  RETURN v_hit IS NOT NULL;
END;
$$;
