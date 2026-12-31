CREATE TABLE IF NOT EXISTS smtp_tpl (
  tpl_key TEXT NOT NULL,
  lang TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  evt_id u64 NOT NULL REFERENCES evt(id),
  PRIMARY KEY (tpl_key, lang)
);
