// Pure Web-Standard AnyDB Worker deploy, secret, and trigger control-plane client.
const U64_MAX = 18446744073709551615n,
  SECRET_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/,
  ENC = new TextEncoder(),
  toBase64 = (bytes) => {
    let bin = ''
    for (let i = 0; i < bytes.length; ++i) bin += String.fromCharCode(bytes[i])
    return btoa(bin)
  }

export const BUNDLE_OPT_SECRET_KEY_LI = 0,
  BUNDLE_OPT_BUCKET_LI = 1,
  BUNDLE_OPT_CRON_LI = 2,
  BUNDLE_OPT_COMPAT_DATE = 3,
  BUNDLE_OPT_COMPAT_FLAG_LI = 4,
  BUNDLE_OPT_ENV_VAR_LI = 5,
  ANYDB_OPT_ENV = 0,
  ANYDB_OPT_REQUEST = 1,
  ANYDB_OPT_PROD_EVT = 2,
  ANYDB_OPT_READ_ONLY = 3,
  ANYDB_OPT_BODY = 4,
  ANYDB_OPT_TOKEN = 5,
  ANYDB_OPT_SECRET_LI = 6,
  ANYDB_OPT_TRIGGER_LI = 7,
  ANYDB_OPT_BUNDLE_OPT = 8,
  RULE_SOURCE_PREFIX = 0,
  RULE_EVENT_MASK = 1,
  RULE_TARGET_PATH = 2,
  RULE_ENGINE_MASK = 3,
  RULE_MAX_DEPTH = 4,
  RULE_TIMEOUT_MS = 5,
  RULE_MAX_ATTEMPTS = 6,
  RULE_BASE_BACKOFF_MS = 7,
  RULE_ENABLED = 8,
  RULE_IS_ALERT = 9,
  RULE_SCOPE = 10,
  bundleOptParse = (opt_li) => {
    const out = [[], [], [], '', [], []]
    for (let i = 0; i < opt_li.length; ++i) {
      const [key, val] = opt_li[i]
      if (key < 0 || key >= out.length) throw Error('Unknown bundle option key: ' + key)
      out[key] = val
    }
    return out
  },
  secretKeysNorm = (key_li) => {
    const seen = new Set(),
      out_li = []
    for (let i = 0; i < key_li.length; ++i) {
      const key = String(key_li[i] ?? '').trim()
      if (!SECRET_KEY_RE.test(key)) throw Error('Invalid secret_key_li entry: ' + key)
      if (!seen.has(key)) {
        seen.add(key)
        out_li.push(key)
      }
    }
    return [out_li, seen]
  },
  bucketsNorm = (bucket_li) =>
    bucket_li.map((item) =>
      Array.isArray(item)
        ? { binding: String(item[0]), prefix: String(item[1] ?? ''), read_only: Boolean(item[2]) }
        : {
            binding: String(item.binding),
            prefix: String(item.prefix ?? ''),
            read_only: Boolean(item.read_only)
          }
    ),
  envVarsNorm = (env_var_li, secret_set) =>
    env_var_li.map((item) => {
      const [key, value] = Array.isArray(item) ? item : [item?.key, item?.value],
        clean = String(key ?? '').trim()
      if (!clean) throw Error('Empty env_var_li key')
      if (secret_set.has(clean))
        throw Error('Secret key must not be placed in env_var_li: ' + clean)
      return { key: clean, value: String(value ?? '') }
    }),
  bundlePayloadMake = (
    tenant_id,
    db_name,
    name = 'srv-app',
    read_only = false,
    code_bytes,
    opt_li = []
  ) => {
    if (
      typeof tenant_id !== 'string' ||
      !/^[1-9][0-9]{0,19}$/.test(tenant_id) ||
      BigInt(tenant_id) > U64_MAX
    )
      throw Error('Invalid AnyDB tenant_id')
    if (!db_name?.trim() || db_name.includes('\0')) throw Error('Invalid logical database name')
    const [raw_secret_li, raw_bucket_li, raw_cron_li, raw_compat_date, raw_flag_li, raw_env_li] =
        bundleOptParse(opt_li),
      [secret_key_li, secret_set] = secretKeysNorm(raw_secret_li ?? []),
      bytes =
        typeof code_bytes === 'string'
          ? ENC.encode(code_bytes)
          : code_bytes instanceof Uint8Array
            ? code_bytes
            : new Uint8Array(code_bytes),
      path = 'worker.js',
      manifest = {
        tenant_id: JSON.rawJSON(tenant_id),
        name,
        entry: path,
        chunk_li: [{ path, kind: 'esm', size: bytes.length }],
        binding_li: [{ binding: 'PG', db_name, read_only: Boolean(read_only) }]
      }
    if (raw_bucket_li?.length) manifest.bucket_li = bucketsNorm(raw_bucket_li)
    if (raw_cron_li?.length)
      manifest.cron_li = raw_cron_li.map((c) => String(c).trim()).filter(Boolean)
    if (raw_compat_date) manifest.compat_date = String(raw_compat_date).trim()
    if (raw_flag_li?.length)
      manifest.compat_flag_li = raw_flag_li.map((f) => String(f).trim()).filter(Boolean)
    if (secret_key_li.length) manifest.secret_key_li = secret_key_li
    if (raw_env_li?.length) manifest.env_var_li = envVarsNorm(raw_env_li, secret_set)
    return JSON.stringify({
      manifest,
      chunk_li: [{ path, data_b64: toBase64(bytes) }]
    })
  },
  anydbBaseUrlAssert = (raw_url) => {
    const url = URL.parse(String(raw_url ?? '').trim())
    if (
      !url ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      )
    )
      throw Error('ANYDB_URL must be HTTPS or loopback HTTP')
    return url.href.replace(/\/+$/, '')
  },
  ruleTargetNorm = (worker_name, raw_target) => {
    const clean = String(raw_target ?? '')
      .trim()
      .replace(/^\/+|\/+$/g, '')
    if (!clean) return '/' + worker_name + '/deploy'
    const seg_li = clean.split('/')
    if (seg_li.length === 1) return '/' + worker_name + '/' + seg_li[0]
    if (seg_li[0] !== worker_name)
      throw Error('Trigger rule target_path must stay inside worker namespace: ' + raw_target)
    return '/' + clean
  },
  ruleSpecNorm = (worker_name, spec) => {
    const [
      source_prefix = 'sys/cert/',
      event_mask = 0,
      raw_target = '/deploy',
      engine_mask = 0,
      max_depth = 4,
      timeout_ms = 5000,
      max_attempts = 5,
      base_backoff_ms = 1000,
      enabled = true,
      is_alert_rule = false,
      scope = 0
    ] = spec
    return {
      source_prefix: String(source_prefix),
      event_mask: Number(event_mask),
      target_path: ruleTargetNorm(worker_name, raw_target),
      engine_mask: Number(engine_mask),
      max_depth: Number(max_depth),
      timeout_ms: Number(timeout_ms),
      max_attempts: Number(max_attempts),
      base_backoff_ms: Number(base_backoff_ms),
      enabled: Boolean(enabled),
      is_alert_rule: Boolean(is_alert_rule),
      scope: Number(scope)
    }
  },
  ruleSame = (existing, desired) =>
    existing &&
    existing.source_prefix === desired.source_prefix &&
    Number(existing.event_mask) === desired.event_mask &&
    existing.target_path === desired.target_path &&
    Number(existing.engine_mask) === desired.engine_mask &&
    Number(existing.max_depth) === desired.max_depth &&
    Number(existing.timeout_ms) === desired.timeout_ms &&
    Number(existing.max_attempts) === desired.max_attempts &&
    Number(existing.base_backoff_ms) === desired.base_backoff_ms &&
    Boolean(existing.enabled) === desired.enabled &&
    Boolean(existing.is_alert_rule) === desired.is_alert_rule &&
    Number(existing.scope ?? 0) === desired.scope,
  apiRequestJson = async (request, endpoint, method, token, body, label) => {
    const headers = { authorization: 'Bearer ' + token }
    if (body !== undefined) headers['content-type'] = 'application/json'
    const res = await request(endpoint, {
      method,
      redirect: 'error',
      headers,
      ...(body !== undefined ? { body } : {})
    })
    if (!res.ok) throw Error(label + ' failed HTTP ' + res.status)
    const payload = await res.json()
    if (!payload?.ok) throw Error(label + ' rejected')
    return payload
  },
  mergeBundleOpt = (bundle_opt, secret_li) => {
    const extra_keys = secret_li.map(([key]) => {
      const clean = String(key ?? '').trim()
      if (!clean) throw Error('Empty secret key')
      return clean
    })
    if (!extra_keys.length) return bundle_opt
    const existing_entry = bundle_opt.find(([k]) => k === BUNDLE_OPT_SECRET_KEY_LI),
      merged_keys = [...new Set([...(existing_entry?.[1] ?? []), ...extra_keys])],
      rest = bundle_opt.filter(([k]) => k !== BUNDLE_OPT_SECRET_KEY_LI)
    return [...rest, [BUNDLE_OPT_SECRET_KEY_LI, merged_keys]]
  },
  secretSync = async (request, base_url, token, tenant_id, worker_name, secret_li) => {
    const items = secret_li.map(([secret_key, secret_value]) => {
      const key = String(secret_key ?? '').trim()
      if (!key) throw Error('Empty secret key')
      if (secret_value == null) throw Error('Missing secret value for ' + key)
      return { secret_key: key, secret_value: String(secret_value) }
    })
    await apiRequestJson(
      request,
      base_url + '/api/v1/worker/secret',
      'POST',
      token,
      JSON.stringify({
        tenant_id: JSON.rawJSON(tenant_id),
        worker_name,
        secret_li: items
      }),
      'AnyDB secret sync'
    )
  },
  triggerRuleList = async (request, base_url, token, worker_name = '') => {
    const qs = worker_name ? '?worker_name=' + encodeURIComponent(worker_name) : '',
      data = await apiRequestJson(
        request,
        base_url + '/api/v1/trigger/rule' + qs,
        'GET',
        token,
        undefined,
        'AnyDB trigger rule list'
      )
    return Array.isArray(data?.rule_li) ? data.rule_li : Array.isArray(data) ? data : []
  },
  triggerRuleSync = async (request, base_url, token, tenant_id, worker_name, rule_spec_li) => {
    const existing_li = await triggerRuleList(request, base_url, token, worker_name)
    for (let i = 0; i < rule_spec_li.length; ++i) {
      const desired = ruleSpecNorm(worker_name, rule_spec_li[i]),
        matched = existing_li.find(
          (row) =>
            row.source_prefix === desired.source_prefix && row.target_path === desired.target_path
        )
      if (ruleSame(matched, desired)) continue
      await apiRequestJson(
        request,
        base_url + '/api/v1/trigger/rule',
        'POST',
        token,
        JSON.stringify({
          tenant_id: JSON.rawJSON(tenant_id),
          worker_name,
          ...(matched?.rule_id != null ? { rule_id: matched.rule_id } : {}),
          ...desired
        }),
        'AnyDB trigger rule sync'
      )
    }
  },
  triggerRuleSave = (request, base_url, token, tenant_id, worker_name, rule_obj) => {
    const target_path = ruleTargetNorm(worker_name, rule_obj.target_path ?? '/deploy')
    return apiRequestJson(
      request,
      base_url + '/api/v1/trigger/rule',
      'POST',
      token,
      JSON.stringify({
        tenant_id: JSON.rawJSON(String(tenant_id)),
        worker_name,
        ...(rule_obj.rule_id != null ? { rule_id: rule_obj.rule_id } : {}),
        source_prefix: String(rule_obj.source_prefix ?? 'sys/cert/'),
        event_mask: Number(rule_obj.event_mask ?? 0),
        target_path,
        engine_mask: Number(rule_obj.engine_mask ?? 0),
        max_depth: Number(rule_obj.max_depth ?? 4),
        timeout_ms: Number(rule_obj.timeout_ms ?? 5000),
        max_attempts: Number(rule_obj.max_attempts ?? 5),
        base_backoff_ms: Number(rule_obj.base_backoff_ms ?? 1000),
        enabled: rule_obj.enabled !== false,
        is_alert_rule: Boolean(rule_obj.is_alert_rule),
        scope: Number(rule_obj.scope ?? 0)
      }),
      'AnyDB trigger rule save'
    )
  },
  triggerRuleDelete = (request, base_url, token, tenant_id, rule_id) =>
    apiRequestJson(
      request,
      base_url + '/api/v1/trigger/rule',
      'DELETE',
      token,
      JSON.stringify({
        tenant_id: JSON.rawJSON(String(tenant_id)),
        rule_id
      }),
      'AnyDB trigger rule delete'
    ),
  triggerErrorList = async (request, base_url, token, worker_name = '', limit = 50) => {
    const qs = new URLSearchParams({ limit: String(limit) })
    if (worker_name) qs.set('worker_name', worker_name)
    const data = await apiRequestJson(
      request,
      base_url + '/api/v1/trigger/error?' + qs.toString(),
      'GET',
      token,
      undefined,
      'AnyDB trigger error list'
    )
    return Array.isArray(data?.error_li) ? data.error_li : []
  },
  triggerTestEmit = (request, base_url, token, tenant_id, event_obj) =>
    apiRequestJson(
      request,
      base_url + '/api/v1/trigger/test',
      'POST',
      token,
      JSON.stringify({
        tenant_id: JSON.rawJSON(String(tenant_id)),
        ...event_obj
      }),
      'AnyDB trigger test emit'
    ),
  triggerErrorReplay = (request, base_url, token, tenant_id, error_id) =>
    apiRequestJson(
      request,
      base_url + '/api/v1/trigger/replay',
      'POST',
      token,
      JSON.stringify({
        tenant_id: JSON.rawJSON(String(tenant_id)),
        error_id
      }),
      'AnyDB trigger replay'
    ),
  deployPost = async (
    request,
    base_url,
    token,
    tenant_id,
    db_name,
    name,
    body,
    secret_li = [],
    trigger_li = []
  ) => {
    await apiRequestJson(
      request,
      base_url + '/api/v1/worker/deploy',
      'POST',
      token,
      body,
      'AnyDB deploy'
    )
    if (secret_li?.length) await secretSync(request, base_url, token, tenant_id, name, secret_li)
    if (trigger_li?.length)
      await triggerRuleSync(request, base_url, token, tenant_id, name, trigger_li)
    return [name, tenant_id, db_name]
  }
