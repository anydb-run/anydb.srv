-- @audit
CREATE OR REPLACE FUNCTION ssl_cert_renew(
  p_id u64,
  p_uid u64,
  p_stage TEXT,
  p_cert_version u64,
  p_fp TEXT,
  p_not_after_ms u64,
  p_cert_pem TEXT,
  p_key_secret TEXT,
  p_err TEXT,
  p_now u64,
  p_evt_id u64
) RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
  v_hit u64;
BEGIN
  UPDATE ssl_cert
  SET
    stage = p_stage,
    cert_version = p_cert_version,
    fingerprint_sha256 = CASE WHEN COALESCE(p_fp, '') = '' THEN fingerprint_sha256 ELSE p_fp END,
    not_after_ms = CASE WHEN p_not_after_ms = 0::u64 THEN not_after_ms ELSE p_not_after_ms END,
    cert_pem = CASE WHEN COALESCE(p_cert_pem, '') = '' THEN cert_pem ELSE p_cert_pem END,
    key_enc = CASE WHEN COALESCE(p_key_secret, '') = '' THEN key_enc ELSE p_key_secret END,
    last_err = COALESCE(p_err, ''),
    evt_id = p_evt_id,
    updated_at = p_now
  WHERE id = p_id AND uid = p_uid
  RETURNING id INTO v_hit;
  RETURN v_hit IS NOT NULL;
END;
$$;
