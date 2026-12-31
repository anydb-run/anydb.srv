// Cloudflare DNS v4 paginated record listing, idempotent upsert, and deletion.
import pages from '@anydb.run/cloud-sign/page'
import {
  DNS_REC_ID,
  DNS_REC_NAME,
  DNS_REC_PROXIED,
  DNS_REC_RR,
  DNS_REC_TTL,
  DNS_REC_TYPE,
  DNS_REC_VALUE_LI,
  dnsFilterParse,
  dnsFqdnFromRr,
  dnsRecMake,
  dnsRrFromFqdn,
  FILTER_NAME,
  FILTER_TYPE
} from '@anydb.run/dns/record'
import { txtUnquote } from '@anydb.run/dns/txt'
import { txtFormat } from '@anydb.run/x509/domain'
import { cfApiCall, cfZoneResolve } from './zone.js'

const REC_PAGE_SIZE = 100,
  toRecTuple = (item, zone_name) => {
    const type = String(item.type ?? '').toUpperCase(),
      val = type === 'TXT' ? txtFormat(item.content) : String(item.content ?? '').trim()
    return dnsRecMake(
      dnsRrFromFqdn(item.name, zone_name),
      type,
      [val],
      Number(item.ttl ?? 1),
      Boolean(item.proxied),
      '',
      String(item.id ?? ''),
      item.name
    )
  }

export const cfListRecords = async (token, domain, filter_li = [], opt_li = []) => {
    const [zone_id, zone_name] = await cfZoneResolve(token, domain, opt_li),
      [type, rr, fqdn_filter] = dnsFilterParse(filter_li),
      target_name = fqdn_filter
        ? dnsFqdnFromRr(fqdn_filter, zone_name)
        : rr
          ? dnsFqdnFromRr(rr, zone_name)
          : '',
      out_li = [],
      readPage = async (page, size) => {
        const qs = new URLSearchParams({
          per_page: String(size),
          page: String(page)
        })
        if (type) qs.set('type', String(type).toUpperCase())
        if (target_name) qs.set('name', target_name)
        const data = await cfApiCall(
            token,
            '/zones/' + encodeURIComponent(zone_id) + '/dns_records?' + qs.toString(),
            'GET',
            undefined,
            opt_li
          ),
          rows = Array.isArray(data.result) ? data.result : [],
          total = data.result_info?.total_count
        return [rows, Number.isSafeInteger(total) ? total : rows.length]
      }
    for await (const page_rows of pages(readPage, REC_PAGE_SIZE)) {
      for (let i = 0; i < page_rows.length; ++i) out_li.push(toRecTuple(page_rows[i], zone_name))
    }
    return out_li
  },
  cfUpsertRecord = async (token, domain, rec, opt_li = []) => {
    const [zone_id, zone_name] = await cfZoneResolve(token, domain, opt_li),
      type = String(rec[DNS_REC_TYPE] ?? '').toUpperCase(),
      fqdn = dnsFqdnFromRr(rec[DNS_REC_RR], rec[DNS_REC_NAME] || zone_name),
      raw_val = rec[DNS_REC_VALUE_LI]?.[0] ?? '',
      content = type === 'TXT' ? txtUnquote(raw_val) : String(raw_val).trim(),
      ttl = Number(rec[DNS_REC_TTL] ?? 60),
      proxied = Boolean(rec[DNS_REC_PROXIED]),
      body = { type, name: fqdn, content, ttl, proxied }
    if (rec[DNS_REC_ID]) {
      const res = await cfApiCall(
        token,
        '/zones/' +
          encodeURIComponent(zone_id) +
          '/dns_records/' +
          encodeURIComponent(rec[DNS_REC_ID]),
        'PUT',
        body,
        opt_li
      )
      return [String(res.result?.id ?? rec[DNS_REC_ID]), true]
    }
    const existing_li = await cfListRecords(
        token,
        domain,
        [
          [FILTER_TYPE, type],
          [FILTER_NAME, fqdn]
        ],
        opt_li
      ),
      norm_val = type === 'TXT' ? txtFormat(content) : content,
      same = existing_li.find((item) => item[DNS_REC_VALUE_LI][0] === norm_val)
    if (same) {
      if (same[DNS_REC_TTL] === ttl && same[DNS_REC_PROXIED] === proxied)
        return [same[DNS_REC_ID], false]
      const res = await cfApiCall(
        token,
        '/zones/' +
          encodeURIComponent(zone_id) +
          '/dns_records/' +
          encodeURIComponent(same[DNS_REC_ID]),
        'PUT',
        body,
        opt_li
      )
      return [String(res.result?.id ?? same[DNS_REC_ID]), true]
    }
    if (type === 'CNAME' && existing_li.length === 1) {
      const cur = existing_li[0],
        res = await cfApiCall(
          token,
          '/zones/' +
            encodeURIComponent(zone_id) +
            '/dns_records/' +
            encodeURIComponent(cur[DNS_REC_ID]),
          'PUT',
          body,
          opt_li
        )
      return [String(res.result?.id ?? cur[DNS_REC_ID]), true]
    }
    const res = await cfApiCall(
      token,
      '/zones/' + encodeURIComponent(zone_id) + '/dns_records',
      'POST',
      body,
      opt_li
    )
    return [String(res.result?.id ?? ''), true]
  },
  cfDeleteRecord = async (token, domain, rec_id, opt_li = []) => {
    const [zone_id] = await cfZoneResolve(token, domain, opt_li)
    await cfApiCall(
      token,
      '/zones/' + encodeURIComponent(zone_id) + '/dns_records/' + encodeURIComponent(rec_id),
      'DELETE',
      undefined,
      opt_li
    )
    return true
  }
