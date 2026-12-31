CREATE TABLE IF NOT EXISTS app_user (
  id u64 PRIMARY KEY,
  name varchar(255) NOT NULL,
  email varchar(255) UNIQUE
);
