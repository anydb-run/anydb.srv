// Huawei Cloud DNS v2 signed HTTP transport, zone resolution, and zone ensure helpers.
import { hwSignHeaders } from '@anydb.run/cloud-sign/huawei'
import { DNS_OPT_ZONE_ID, dnsOptParse, dnsRetryFetch } from '@anydb.run/dns/driver'
import { dnsZoneMatch } from '@anydb.run/dns/record'
import { domainClean } from '@anydb.run/x509/domain'

const ZONE_PAGE_LIMIT = 500

export const HUAWEI_DNS_BASE = 'https://dns.myhuaweicloud.com',
  HW_LINE_DEFAULT = 'default_view',
  hwDnsReq = async (ak, sk, method, path, body, opt_li = []) => {
    const [base, fetch_impl, , , , , signal] = dnsOptParse(opt_li, HUAWEI_DNS_BASE),
      url = base + path,
      body_str = body === undefined ? '' : JSON.stringify(body),
      res = await dnsRetryFetch(
        async () => {
          const headers = await hwSignHeaders(ak, sk, method, url, body_str),
            init = {
              method,
              headers,
              redirect: 'manual',
              signal: signal ?? AbortSignal.timeout(10000)
            }
          if (body_str) init.body = body_str
          return fetch_impl(url, init)
        },
        opt_li,
        method
      ),
      text = await res.text()
    if (!res.ok) {
      const err = Error('Huawei DNS ' + method + ' failed (' + res.status + ')')
      err.status = res.status
      throw err
    }
    return text ? JSON.parse(text) : null
  },
  hwZoneResolve = async (ak, sk, domain, opt_li = []) => {
    const clean = domainClean(domain),
      explicit = opt_li.find(([key]) => key === DNS_OPT_ZONE_ID)?.[1]
    if (explicit) return [String(explicit), clean]
    const fqdn = clean + '.',
      exact_res = await hwDnsReq(
        ak,
        sk,
        'GET',
        '/v2/zones?name=' + encodeURIComponent(fqdn) + '&search_mode=equal',
        undefined,
        opt_li
      ),
      exact_li = (exact_res?.zones ?? []).map((zone) => [zone.id, domainClean(zone.name)]),
      exact = dnsZoneMatch(clean, exact_li)
    if (exact) return exact
    const all_li = []
    let offset = 0
    for (;;) {
      const qs = new URLSearchParams({
          limit: String(ZONE_PAGE_LIMIT),
          offset: String(offset)
        }),
        page_res = await hwDnsReq(ak, sk, 'GET', '/v2/zones?' + qs.toString(), undefined, opt_li),
        rows = page_res?.zones,
        total = page_res?.metadata?.total_count
      if (!Array.isArray(rows)) throw Error('Incomplete or pending DNS response')
      for (let i = 0; i < rows.length; ++i) {
        const zone = rows[i]
        if (zone?.id && zone?.name) all_li.push([zone.id, domainClean(zone.name)])
      }
      offset += rows.length
      if (Number.isSafeInteger(total)) {
        if (offset >= total) break
        if (!rows.length) throw Error('Incomplete or pending DNS response')
      } else if (rows.length < ZONE_PAGE_LIMIT) {
        break
      }
    }
    const found = dnsZoneMatch(clean, all_li)
    if (!found) throw Error('Huawei DNS zone not found')
    return found
  },
  hwZoneId = async (ak, sk, domain, opt_li = []) => {
    const [zone_id] = await hwZoneResolve(ak, sk, domain, opt_li)
    return zone_id
  },
  hwZoneEnsure = async (ak, sk, domain, opt_li = []) => {
    const fqdn = domainClean(domain) + '.',
      res = await hwDnsReq(
        ak,
        sk,
        'GET',
        '/v2/zones?name=' + encodeURIComponent(fqdn) + '&search_mode=equal',
        undefined,
        opt_li
      ),
      found = (res?.zones ?? []).find((zone) => String(zone.name ?? '').toLowerCase() === fqdn)
    if (found?.id) return [found.id, false]
    const created = await hwDnsReq(
      ak,
      sk,
      'POST',
      '/v2/zones',
      { name: fqdn, zone_type: 'public' },
      opt_li
    )
    if (!created?.id) throw Error('Huawei DNS create zone returned empty id')
    return [created.id, true]
  }
