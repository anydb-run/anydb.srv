CREATE TABLE IF NOT EXISTS site_mod (
  site_id u64 NOT NULL,
  mod_name TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  version u32 NOT NULL DEFAULT 1::u32,
  updated_at u64 NOT NULL DEFAULT 0::u64,
  evt_id u64 NOT NULL DEFAULT 0::u64,
  PRIMARY KEY (site_id, mod_name)
);
