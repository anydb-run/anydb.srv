CREATE TABLE IF NOT EXISTS captcha_token (
  token hash32 PRIMARY KEY,
  device_id u64 NOT NULL DEFAULT 0::u64,
  expire_ts u64 NOT NULL
);

CREATE INDEX IF NOT EXISTS captcha_token_expire_idx
  ON captcha_token (expire_ts ASC);
