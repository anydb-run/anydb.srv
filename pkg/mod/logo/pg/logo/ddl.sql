CREATE TABLE IF NOT EXISTS logo (
  uid u64 PRIMARY KEY,
  hash hash32 NOT NULL REFERENCES file_obj(hash),
  x u32 NOT NULL,
  y u32 NOT NULL,
  size u32 NOT NULL,
  evt_id u64 NOT NULL REFERENCES evt(id)
);
