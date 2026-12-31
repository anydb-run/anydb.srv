CREATE SEQUENCE IF NOT EXISTS agent_id_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS agent (
  hash hash16 NOT NULL,
  id u64 NOT NULL DEFAULT (nextval('agent_id_seq')::u64) PRIMARY KEY,
  val TEXT NOT NULL
);

ALTER SEQUENCE agent_id_seq OWNED BY agent.id;

CREATE UNIQUE INDEX IF NOT EXISTS agent_hash_uidx
  ON agent (hash)
  INCLUDE (id);
