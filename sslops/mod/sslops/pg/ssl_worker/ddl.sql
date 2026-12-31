CREATE SEQUENCE IF NOT EXISTS ssl_worker_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS ssl_worker (
  id u64 NOT NULL DEFAULT (nextval('ssl_worker_id_seq')::u64) PRIMARY KEY,
  uid u64 NOT NULL DEFAULT 0::u64,
  worker_name TEXT NOT NULL,
  tpl_id TEXT NOT NULL,
  secret_keys TEXT NOT NULL DEFAULT '[]',
  trigger_prefix TEXT NOT NULL DEFAULT 'sys/cert/',
  target_path TEXT NOT NULL DEFAULT '/deploy',
  last_deploy_at u64 NOT NULL DEFAULT 0::u64,
  status TEXT NOT NULL DEFAULT 'draft',
  last_err TEXT NOT NULL DEFAULT '',
  evt_id u64 NOT NULL REFERENCES evt(id),
  updated_at u64 NOT NULL DEFAULT (FLOOR(EXTRACT(EPOCH FROM now()))::BIGINT::u64)
);

ALTER SEQUENCE ssl_worker_id_seq OWNED BY ssl_worker.id;

CREATE UNIQUE INDEX IF NOT EXISTS ssl_worker_uid_name_idx
  ON ssl_worker (uid, worker_name);
