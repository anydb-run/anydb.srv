CREATE TABLE IF NOT EXISTS site_host (
  host TEXT PRIMARY KEY,
  site_id u64 NOT NULL REFERENCES site(id) ON DELETE CASCADE,
  evt_id u64 NOT NULL REFERENCES evt(id)
);

CREATE INDEX IF NOT EXISTS site_host_site_idx
  ON site_host (site_id);
