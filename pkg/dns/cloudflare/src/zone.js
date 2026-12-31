// Cloudflare API v4 HTTP transport (Token / Global Key + 429/5xx retry) and Zone longest-match resolution.
import { CF_API_BASE, cfAuthHeaders } from '@anydb.run/cloud-sign/cloudflare'
import pages from '@anydb.run/cloud-sign/page'
import { DNS_OPT_ZONE_ID, dnsOptParse, dnsRetryFetch } from '@anydb.run/dns/driver'
import { dnsZoneMatch } from '@anydb.run/dns/record'
import { domainClean } from '@anydb.run/x509/domain'

const ZONE_PAGE_SIZE = 50

export const CF_DNS_BASE = CF_API_BASE,
  cfApiCall = async (token, path, method = 'GET', body, opt_li = []) => {
    const [base, fetch_impl, , , , , signal] = dnsOptParse(opt_li, CF_DNS_BASE),
      has_body = body !== undefined,
      headers = cfAuthHeaders(token, has_body),
      init = {
        method,
        headers,
        redirect: 'manual'
      }
    if (has_body) init.body = JSON.stringify(body)
    const res = await dnsRetryFetch(
        () =>
          fetch_impl(base + path, {
            ...init,
            signal: signal ?? AbortSignal.timeout(15000)
          }),
        opt_li,
        method
      ),
      data = await res.json().catch(() => null)
    if (!res.ok || !data?.success) {
      const errors = Array.isArray(data?.errors) ? data.errors : [],
        detail = errors
          .map((item) => item.code)
          .filter(Number.isInteger)
          .join('; '),
        err = Error(
          'Cloudflare DNS ' +
            method +
            ' failed (' +
            res.status +
            '): ' +
            (detail || 'Invalid API response')
        )
      err.status = res.status
      err.apiCode = errors[0]?.code
      err.accessDenied =
        res.status === 403 &&
        errors.some(
          ({ code, message }) => code === 10000 || message === 'request is not authorized'
        )
      throw err
    }
    return data
  },
  cfZoneList = async (token, opt_li = []) => {
    const out_li = [],
      readPage = async (page, size) => {
        const data = await cfApiCall(
            token,
            '/zones?per_page=' + size + '&page=' + page,
            'GET',
            undefined,
            opt_li
          ),
          rows = Array.isArray(data.result) ? data.result : [],
          total = data.result_info?.total_count
        return [rows, Number.isSafeInteger(total) ? total : rows.length]
      }
    for await (const page_rows of pages(readPage, ZONE_PAGE_SIZE)) {
      for (let i = 0; i < page_rows.length; ++i) {
        const zone = page_rows[i]
        if (zone?.id && zone?.name) out_li.push([zone.id, domainClean(zone.name)])
      }
    }
    return out_li
  },
  cfZoneResolve = async (token, domain, opt_li = []) => {
    const explicit = opt_li.find(([key]) => key === DNS_OPT_ZONE_ID)?.[1]
    if (explicit) return [String(explicit), domainClean(domain)]
    const zone_li = await cfZoneList(token, opt_li),
      matched = dnsZoneMatch(domain, zone_li)
    if (!matched) throw Error('Cloudflare DNS zone not found')
    return matched
  }
