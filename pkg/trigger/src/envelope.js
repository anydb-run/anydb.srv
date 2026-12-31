// Pure Web-Standard AnyDB trigger envelope parser and path/source dispatcher.
const DEC = new TextDecoder(),
  normPath = (raw) => {
    const cleaned = String(raw ?? '')
      .trim()
      .replace(/^\/+|\/+$/g, '')
    return cleaned ? '/' + cleaned : '/'
  },
  subPathMatch = (sub_path, pattern) => {
    if (!pattern) return true
    const sub = normPath(sub_path)
    if (pattern.endsWith('/*')) {
      const base = normPath(pattern.slice(0, -2))
      return base === '/' || sub === base || sub.startsWith(base + '/')
    }
    const want = normPath(pattern)
    if (sub === want) return true
    const seg_li = sub.split('/').filter(Boolean),
      want_li = want.split('/').filter(Boolean)
    return want_li.length === 1 && seg_li.length === 2 && seg_li[1] === want_li[0]
  },
  specMatch = (meta, spec) => {
    if (typeof spec === 'string') return subPathMatch(meta[EV_SUB_PATH], spec)
    const [sub_pat, src_prefix, kind_pat] = spec
    if (sub_pat && !subPathMatch(meta[EV_SUB_PATH], sub_pat)) return false
    if (src_prefix && !meta[EV_SOURCE_PATH].startsWith(String(src_prefix))) return false
    if (kind_pat && meta[EV_KIND] !== kind_pat) return false
    return true
  }

export const EV_ID = 0,
  EV_SOURCE_PATH = 1,
  EV_KIND = 2,
  EV_SUB_PATH = 3,
  EV_TS_MS = 4,
  EV_ATTEMPT = 5,
  EV_TRACE_ID = 6,
  EV_HOP_DEPTH = 7,
  eventMeta = (ev) => {
    const raw_ts = Number(ev?.tsMs ?? ev?.ts_ms ?? ev?.ts?.physical_ms),
      ts_ms = Number.isFinite(raw_ts) && raw_ts > 0 ? raw_ts : Date.now(),
      raw_attempt = Number(ev?.attempt ?? 1),
      raw_hop = Number(ev?.hop_depth ?? 0)
    return [
      ev?.event_id ?? '',
      String(ev?.source_path ?? ''),
      String(ev?.event_kind ?? ''),
      normPath(ev?.target_sub_path || ev?.path || '/'),
      ts_ms,
      Number.isFinite(raw_attempt) && raw_attempt > 0 ? raw_attempt : 1,
      ev?.trace_id ?? '',
      Number.isFinite(raw_hop) && raw_hop >= 0 ? raw_hop : 0
    ]
  },
  eventPayloadParse = (ev) => {
    const raw = ev?.payload
    if (raw == null || raw === '') return null
    if (raw instanceof Uint8Array) {
      const text = DEC.decode(raw).trim()
      if (!text) return null
      try {
        return JSON.parse(text)
      } catch {
        throw Error('Invalid trigger payload JSON')
      }
    }
    if (typeof raw === 'string') {
      const text = raw.trim()
      if (!text) return null
      try {
        return JSON.parse(text)
      } catch {
        throw Error('Invalid trigger payload JSON')
      }
    }
    if (typeof raw === 'object') return raw
    throw Error('Unsupported trigger payload type')
  },
  routeMatch = (ev, route_li) => {
    const meta = eventMeta(ev)
    for (let i = 0; i < route_li.length; ++i) {
      const [spec, handler] = route_li[i]
      if (specMatch(meta, spec)) return [handler, meta, i]
    }
    return null
  },
  routeDispatch =
    (route_li, fallback_fn = null) =>
    async (ev, env) => {
      const matched = routeMatch(ev, route_li)
      if (matched) {
        const [handler, meta] = matched
        return handler(ev, env, meta)
      }
      const meta = eventMeta(ev)
      if (fallback_fn) return fallback_fn(ev, env, meta)
      throw Error('Unhandled trigger route: ' + meta[EV_SUB_PATH])
    }
