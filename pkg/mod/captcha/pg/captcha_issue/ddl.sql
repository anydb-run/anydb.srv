CREATE TABLE IF NOT EXISTS captcha_issue (
  id hash16 PRIMARY KEY,
  entropy hash32 NOT NULL,
  issued_ms u64 NOT NULL,
  device_id u64 NOT NULL DEFAULT 0::u64
);

CREATE INDEX IF NOT EXISTS captcha_issue_ms_idx
  ON captcha_issue (issued_ms ASC);
