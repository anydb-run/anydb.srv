CREATE TABLE IF NOT EXISTS file_quota (
  uid u64 PRIMARY KEY,
  used_bytes u64 NOT NULL DEFAULT 0::u64
);
