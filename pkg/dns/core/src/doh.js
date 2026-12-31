// Web-standard DoH authoritative propagation probing (RFC 8484 JSON API).
import { domainClean } from '@anydb.run/x509/domain'
import { txtUnquote } from './txt.js'

const TYPE_CODE_MAP = new Map([
    ['A', 1],
    ['NS', 2],
    ['CNAME', 5],
    ['SOA', 6],
    ['TXT', 16],
    ['AAAA', 28]
  ]),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  optParse = (opt_li) => {
    const out = ['TXT', 60000, 2000, [DOH_GOOGLE, DOH_CLOUDFLARE], fetch, sleep, null, Date.now]
    for (let i = 0; i < opt_li.length; ++i) {
      const [key, val] = opt_li[i],
        idx = key - 1
      if (idx < 0 || idx >= out.length) throw Error('Unknown propagation option key: ' + key)
      out[idx] = val
    }
    return out
  }

export const DOH_GOOGLE = 'https://dns.google/resolve',
  DOH_CLOUDFLARE = 'https://cloudflare-dns.com/dns-query',
  DOH_ALIYUN = 'https://dns.alidns.com/resolve',
  PROP_TYPE = 1,
  PROP_TIMEOUT_MS = 2,
  PROP_INTERVAL_MS = 3,
  PROP_RESOLVER_LI = 4,
  PROP_FETCH = 5,
  PROP_WAIT = 6,
  PROP_SIGNAL = 7,
  PROP_NOW = 8,
  dohQuery = async (fqdn, type = 'TXT', resolver_url = DOH_GOOGLE, fetch_impl = fetch, signal) => {
    const clean = domainClean(fqdn),
      upper = String(type).toUpperCase(),
      want_code = TYPE_CODE_MAP.get(upper),
      url =
        resolver_url + '?name=' + encodeURIComponent(clean) + '&type=' + encodeURIComponent(upper),
      res = await fetch_impl(url, {
        redirect: 'manual',
        signal: signal ?? AbortSignal.timeout(8000),
        headers: { accept: 'application/dns-json' }
      })
    if (!res.ok) return []
    const data = await res.json().catch(() => null),
      answer_li = Array.isArray(data?.Answer) ? data.Answer : []
    return answer_li
      .filter((item) => (want_code ? item.type === want_code : true))
      .map((item) => (upper === 'TXT' ? txtUnquote(item.data) : String(item.data ?? '').trim()))
      .filter(Boolean)
  },
  dohTxtReady = async (
    fqdn,
    expected_li,
    resolver_url = DOH_GOOGLE,
    fetch_impl = fetch,
    signal
  ) => {
    const found_li = await dohQuery(fqdn, 'TXT', resolver_url, fetch_impl, signal),
      found_set = new Set(found_li),
      want_li = expected_li.map(txtUnquote)
    return want_li.every((val) => found_set.has(val))
  },
  waitPropagation = async (fqdn, expected_li, opt_li = []) => {
    const [type, timeout_ms, interval_ms, resolver_li, fetch_impl, waitFn, signal, nowFn] =
        optParse(opt_li),
      upper = String(type).toUpperCase(),
      want_li =
        upper === 'TXT' ? expected_li.map(txtUnquote) : expected_li.map((v) => String(v).trim()),
      deadline = nowFn() + timeout_ms
    for (;;) {
      signal?.throwIfAborted()
      const check_li = await Promise.all(
        resolver_li.map(async (resolver) => {
          const got_set = new Set(await dohQuery(fqdn, upper, resolver, fetch_impl, signal))
          return want_li.every((val) => got_set.has(val))
        })
      )
      if (check_li.every(Boolean)) return true
      if (nowFn() >= deadline) return false
      if (interval_ms > 0) await waitFn(interval_ms)
    }
  }
