CREATE OR REPLACE FUNCTION device_touch(
  p_token hash32,
  p_new_token hash32,
  p_ua_hash hash16,
  p_ua TEXT,
  p_env_hash hash16,
  p_ip INET,
  p_tz TEXT,
  p_lang TEXT
) RETURNS TABLE(device_id u64, env_id u64, is_new BOOLEAN)
LANGUAGE plpgsql
AS $$
DECLARE
  v_device_id u64;
  v_env_id u64;
  v_env_hash hash16;
  v_agent_id u64;
  v_is_new BOOLEAN := false;
BEGIN
  IF p_token IS NOT NULL THEN
    SELECT d.id, d.env_id, d.env_hash
    INTO v_device_id, v_env_id, v_env_hash
    FROM device d
    WHERE d.token = p_token
    LIMIT 1;
  END IF;

  IF v_device_id IS NOT NULL AND v_env_hash = p_env_hash AND v_env_id > 0::u64 THEN
    RETURN QUERY SELECT v_device_id, v_env_id, false;
    RETURN;
  END IF;

  IF v_device_id IS NULL THEN
    INSERT INTO device (token) VALUES (p_new_token) RETURNING id INTO v_device_id;
    v_is_new := true;
  END IF;

  INSERT INTO agent (hash, val) VALUES (p_ua_hash, p_ua) ON CONFLICT (hash) DO NOTHING;
  SELECT a.id INTO v_agent_id FROM agent a WHERE a.hash = p_ua_hash LIMIT 1;

  INSERT INTO device_env (env_hash, device_id, agent_id, ip, tz, lang)
  VALUES (p_env_hash, v_device_id, v_agent_id, p_ip, p_tz, p_lang)
  RETURNING id INTO v_env_id;

  UPDATE device
  SET env_hash = p_env_hash, env_id = v_env_id
  WHERE id = v_device_id;

  RETURN QUERY SELECT v_device_id, v_env_id, v_is_new;
END;
$$;
