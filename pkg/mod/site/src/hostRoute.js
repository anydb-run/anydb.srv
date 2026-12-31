// Bounded TTL cache mapping request Host headers to [schema_name, status, mod_set].
import { schemaAssert, schemaTable } from '@anydb.run/pg/schema'

export const HOST_SCHEMA = 0,
  HOST_STATUS = 1,
  HOST_MOD_SET = 2

const HOST_CACHE_MAX = 1024,
  HOST_CACHE_TTL_MS = 30000,
  HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/,
  cache = new Map()

export const hostNormalize = (raw) => {
    if (typeof raw !== 'string') return ''
    const trimmed = raw.trim().toLowerCase(),
      host = trimmed.startsWith('[') ? trimmed : trimmed.split(':')[0]
    if (!host || !HOST_RE.test(host) || host.includes('..')) return ''
    return host
  },
  hostCacheDrop = (raw) => {
    const host = hostNormalize(raw)
    if (host) cache.delete(host)
  },
  hostCacheClear = () => {
    cache.clear()
  },
  hostResolve = async (query, base_schema, raw_host) => {
    const host = hostNormalize(raw_host)
    if (!host) return null
    const now = Date.now(),
      hit = cache.get(host)
    if (hit && hit[0] > now) return hit[1]
    if (hit) cache.delete(host)
    const [row] = await query(
      'SELECT schema_name, status, mod_li FROM ' +
        schemaTable(base_schema, 'site_host_resolve') +
        '($1)',
      [host]
    )
    if (!row) return null
    const [schema_name, status, mod_li] = row
    schemaAssert(schema_name)
    const entry = [schema_name, Number(status), new Set(mod_li ?? [])]
    if (cache.size >= HOST_CACHE_MAX) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(host, [now + HOST_CACHE_TTL_MS, entry])
    return entry
  }
