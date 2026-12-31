CREATE TABLE IF NOT EXISTS file_obj (
  hash hash32 PRIMARY KEY,
  size u64 NOT NULL,
  mime TEXT NOT NULL,
  status u8 NOT NULL DEFAULT 0::u8,
  evt_id u64 NOT NULL REFERENCES evt(id)
);
