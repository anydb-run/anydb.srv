CREATE OR REPLACE FUNCTION file_quota_sync()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO file_quota (uid, used_bytes)
    VALUES (NEW.uid, NEW.size)
    ON CONFLICT (uid) DO UPDATE
      SET used_bytes = (file_quota.used_bytes::numeric + EXCLUDED.used_bytes::numeric)::u64;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    UPDATE file_quota
    SET used_bytes = GREATEST(0, used_bytes::numeric - OLD.size::numeric)::u64
    WHERE uid = OLD.uid;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS file_ref_quota_trigger ON file_ref;
CREATE TRIGGER file_ref_quota_trigger
AFTER INSERT OR DELETE ON file_ref
FOR EACH ROW EXECUTE FUNCTION file_quota_sync();
