-- @audit
CREATE OR REPLACE FUNCTION ssl_worker_save(
  p_uid u64,
  p_worker_name TEXT,
  p_tpl_id TEXT,
  p_secret_keys TEXT,
  p_trigger_prefix TEXT,
  p_target_path TEXT,
  p_status TEXT,
  p_last_err TEXT,
  p_deploy_at u64,
  p_evt_id u64
) RETURNS u64
LANGUAGE plpgsql
AS $$
DECLARE
  v_id u64;
BEGIN
  INSERT INTO ssl_worker (
    uid,
    worker_name,
    tpl_id,
    secret_keys,
    trigger_prefix,
    target_path,
    status,
    last_err,
    last_deploy_at,
    evt_id
  )
  VALUES (
    p_uid,
    p_worker_name,
    p_tpl_id,
    COALESCE(p_secret_keys, '[]'),
    COALESCE(p_trigger_prefix, 'sys/cert/'),
    COALESCE(p_target_path, '/deploy'),
    COALESCE(p_status, 'deployed'),
    COALESCE(p_last_err, ''),
    p_deploy_at,
    p_evt_id
  )
  ON CONFLICT (uid, worker_name) DO UPDATE SET
    tpl_id = EXCLUDED.tpl_id,
    secret_keys = EXCLUDED.secret_keys,
    trigger_prefix = EXCLUDED.trigger_prefix,
    target_path = EXCLUDED.target_path,
    status = EXCLUDED.status,
    last_err = EXCLUDED.last_err,
    last_deploy_at = EXCLUDED.last_deploy_at,
    evt_id = EXCLUDED.evt_id,
    updated_at = (FLOOR(EXTRACT(EPOCH FROM now()))::BIGINT::u64)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
