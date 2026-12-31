CREATE TABLE IF NOT EXISTS site_login (
  id u64 PRIMARY KEY,
  site_id u64 NOT NULL REFERENCES site(id) ON DELETE CASCADE,
  name varchar(63) NOT NULL UNIQUE,
  role_oid oid NOT NULL,
  evt_id u64 NOT NULL REFERENCES evt(id)
);

CREATE INDEX IF NOT EXISTS site_login_site_idx
  ON site_login (site_id);
