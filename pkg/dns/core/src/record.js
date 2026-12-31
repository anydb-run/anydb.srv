// Normalized array-tuple DNS record representation and zone longest-match resolver.
import { domainClean, txtFormat } from '@anydb.run/x509/domain'

const dotTrim = (val) =>
  String(val ?? '')
    .trim()
    .replace(/\.+$/, '')

export const DNS_REC_ID = 0,
  DNS_REC_NAME = 1,
  DNS_REC_RR = 2,
  DNS_REC_TYPE = 3,
  DNS_REC_VALUE_LI = 4,
  DNS_REC_TTL = 5,
  DNS_REC_PROXIED = 6,
  DNS_REC_LINE = 7,
  FILTER_TYPE = 1,
  FILTER_RR = 2,
  FILTER_NAME = 3,
  dnsFqdnFromRr = (rr, domain) => {
    const clean_domain = domainClean(domain),
      clean_rr = dotTrim(rr).toLowerCase()
    if (!clean_rr || clean_rr === '@') return clean_domain
    if (clean_rr === clean_domain || clean_rr.endsWith('.' + clean_domain)) return clean_rr
    return clean_rr + '.' + clean_domain
  },
  dnsRrFromFqdn = (fqdn, zone_name) => {
    const clean_fqdn = domainClean(fqdn),
      clean_zone = domainClean(zone_name)
    if (!clean_zone || clean_fqdn === clean_zone) return '@'
    const suffix = '.' + clean_zone
    if (clean_fqdn.endsWith(suffix)) return clean_fqdn.slice(0, -suffix.length)
    return clean_fqdn
  },
  dnsRecMake = (rr, type, value_li, ttl = 600, proxied = false, line = '', id = '', name = '') => {
    const upper = String(type ?? '')
        .trim()
        .toUpperCase(),
      raw_li = Array.isArray(value_li) ? value_li : [value_li],
      norm_li = raw_li.map((v) => (upper === 'TXT' ? txtFormat(v) : String(v).trim()))
    return [
      id,
      domainClean(name),
      dotTrim(rr).toLowerCase() || '@',
      upper,
      norm_li,
      ttl,
      Boolean(proxied),
      line
    ]
  },
  dnsFilterParse = (filter_li = []) => {
    const out = ['', '', '']
    for (let i = 0; i < filter_li.length; ++i) {
      const [key, val] = filter_li[i],
        idx = key - 1
      if (idx < 0 || idx >= out.length) throw Error('Unknown DNS filter key: ' + key)
      out[idx] = val ?? ''
    }
    return out
  },
  // Selects the longest matching zone `[id, name]` or string for `domain`.
  dnsZoneMatch = (domain, zone_li) => {
    const target = domainClean(domain)
    if (!target || !Array.isArray(zone_li)) return null
    let best = null,
      best_len = -1
    for (let i = 0; i < zone_li.length; ++i) {
      const item = zone_li[i],
        name = domainClean(Array.isArray(item) ? item[1] : item)
      if (!name) continue
      if (target === name || target.endsWith('.' + name)) {
        if (name.length > best_len) {
          best = item
          best_len = name.length
        }
      }
    }
    return best
  }
