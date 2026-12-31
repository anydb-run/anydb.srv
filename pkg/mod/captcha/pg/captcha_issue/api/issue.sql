CREATE OR REPLACE FUNCTION captcha_issue_create(
  p_id hash16,
  p_entropy hash32,
  p_device_id u64,
  p_ttl_ms BIGINT,
  p_prune_limit INT
) RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM captcha_issue
  WHERE id IN (
    SELECT ci.id FROM captcha_issue ci
    WHERE ci.issued_ms < (FLOOR(EXTRACT(EPOCH FROM clock_timestamp())::double precision * 1000.0)::BIGINT - p_ttl_ms)::u64
    LIMIT p_prune_limit
  );
  INSERT INTO captcha_issue (id, entropy, issued_ms, device_id)
  VALUES (
    p_id,
    p_entropy,
    FLOOR(EXTRACT(EPOCH FROM clock_timestamp())::double precision * 1000.0)::BIGINT::u64,
    COALESCE(p_device_id, 0::u64)
  );
END;
$$;
