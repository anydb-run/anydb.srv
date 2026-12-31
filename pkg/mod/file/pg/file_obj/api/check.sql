CREATE OR REPLACE FUNCTION file_presign_check(
  p_uid u64,
  p_hash hash32
) RETURNS TABLE(used_bytes u64, obj_status u8, obj_size u64)
LANGUAGE sql
AS $$
  SELECT
    COALESCE((SELECT q.used_bytes FROM file_quota q WHERE q.uid = p_uid), 0::u64),
    (SELECT o.status FROM file_obj o WHERE o.hash = p_hash),
    (SELECT o.size FROM file_obj o WHERE o.hash = p_hash);
$$;
