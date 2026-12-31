-- @audit
CREATE OR REPLACE FUNCTION ssl_cert_upsert(
  p_uid u64,
  p_dns_id u64,
  p_domain TEXT,
  p_mode TEXT,
  p_stage TEXT,
  p_evt_id u64
) RETURNS u64
LANGUAGE plpgsql
AS $$
DECLARE
  v_id u64;
BEGIN
  INSERT INTO ssl_cert (uid, dns_id, domain, mode, stage, evt_id)
  VALUES (p_uid, p_dns_id, p_domain, p_mode, p_stage, p_evt_id)
  ON CONFLICT (uid, domain) DO UPDATE SET
    dns_id = EXCLUDED.dns_id,
    mode = EXCLUDED.mode,
    stage = EXCLUDED.stage,
    evt_id = EXCLUDED.evt_id,
    updated_at = (FLOOR(EXTRACT(EPOCH FROM now()))::BIGINT::u64)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
