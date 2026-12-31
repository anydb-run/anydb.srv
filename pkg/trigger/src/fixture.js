// Pure in-memory AnyDB trigger event and Worker env test fixtures.
const optParse = (opt_li, defaults) => {
  const out = defaults.slice()
  for (let i = 0; i < opt_li.length; ++i) {
    const [key, val] = opt_li[i],
      idx = key - 1
    if (idx < 0 || idx >= out.length) throw Error('Unknown fixture option key: ' + key)
    out[idx] = val
  }
  return out
}

export const FIXTURE_SOURCE = 1,
  FIXTURE_SUB_PATH = 2,
  FIXTURE_TS_MS = 3,
  FIXTURE_ATTEMPT = 4,
  FIXTURE_EVENT_ID = 5,
  FIXTURE_TRACE_ID = 6,
  FIXTURE_HOP_DEPTH = 7,
  mockTriggerEvent = (event_kind, payload, opt_li = []) => {
    const [source_path, target_sub_path, tsMs, attempt, event_id, trace_id, hop_depth] = optParse(
        opt_li,
        ['', '/', Date.now(), 1, 1, 1, 0]
      ),
      encoded =
        payload == null
          ? ''
          : typeof payload === 'string' || payload instanceof Uint8Array
            ? payload
            : JSON.stringify(payload)
    return {
      event_id,
      source_path,
      event_kind,
      target_sub_path,
      tsMs,
      attempt,
      trace_id,
      hop_depth,
      payload: encoded
    }
  },
  mockCertEvent = (
    event_kind,
    tenant_id,
    domain,
    cert_version,
    fingerprint_sha256,
    not_after_ms,
    opt_li = []
  ) => {
    const clean = String(domain ?? '')
        .trim()
        .replace(/\.+$/, '')
        .toLowerCase(),
      has_src = opt_li.some(([k]) => k === FIXTURE_SOURCE),
      merged = has_src ? opt_li : [[FIXTURE_SOURCE, 'sys/cert/' + clean], ...opt_li]
    return mockTriggerEvent(
      event_kind,
      {
        tenant_id: String(tenant_id),
        domain: clean,
        cert_version,
        fingerprint_sha256,
        not_after_ms,
        event_kind
      },
      merged
    )
  },
  mockEnv = (secret_pairs = [], extra_pairs = []) => {
    const env = {}
    for (let i = 0; i < secret_pairs.length; ++i) env[secret_pairs[i][0]] = secret_pairs[i][1]
    for (let i = 0; i < extra_pairs.length; ++i) env[extra_pairs[i][0]] = extra_pairs[i][1]
    return env
  },
  invokeTrigger = async (worker_or_fn, ev, env = {}) => {
    const fn = typeof worker_or_fn === 'function' ? worker_or_fn : worker_or_fn?.trigger
    if (typeof fn !== 'function') throw Error('Target worker has no trigger() handler')
    return fn(ev, env)
  }
