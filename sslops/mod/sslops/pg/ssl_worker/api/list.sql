CREATE OR REPLACE FUNCTION ssl_worker_list(p_uid u64)
RETURNS TABLE(
  id u64,
  worker_name TEXT,
  tpl_id TEXT,
  secret_keys TEXT,
  trigger_prefix TEXT,
  target_path TEXT,
  last_deploy_at u64,
  status TEXT,
  last_err TEXT,
  updated_at u64
)
LANGUAGE sql
AS $$
  SELECT
    id,
    worker_name,
    tpl_id,
    secret_keys,
    trigger_prefix,
    target_path,
    last_deploy_at,
    status,
    last_err,
    updated_at
  FROM ssl_worker
  WHERE uid = p_uid
  ORDER BY id DESC
  LIMIT 200;
$$;
