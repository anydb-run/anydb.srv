// Huawei Cloud DNS v2 paginated record listing, idempotent upsert, and deletion.
import {
  DNS_REC_ID,
  DNS_REC_NAME,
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
import { domainClean, txtFormat } from '@anydb.run/x509/domain'
import { hwDnsReq, hwZoneResolve } from './client.js'

const PAGE_LIMIT = 500,
  sameValues = (type, a_li, b_li) => {
    const norm = (li) => li.map((v) => (type === 'TXT' ? txtFormat(v) : String(v).trim())).sort(),
      left = norm(a_li),
      right = norm(b_li)
    return left.length === right.length && left.every((val, idx) => val === right[idx])
  },
  toRecTuple = (item, zone_name) => {
    const type = String(item.type ?? '').toUpperCase(),
      name = domainClean(item.name),
      val_li = (item.records ?? []).map((v) => (type === 'TXT' ? txtFormat(v) : String(v).trim()))
    return dnsRecMake(
      dnsRrFromFqdn(name, zone_name),
      type,
      val_li,
      Number(item.ttl ?? 300),
      false,
      String(item.line ?? ''),
      String(item.id ?? ''),
      name
    )
  }

export const hwListRecords = async (ak, sk, domain, filter_li = [], opt_li = []) => {
    const [zone_id, zone_name] = await hwZoneResolve(ak, sk, domain, opt_li),
      [type, rr, fqdn_filter] = dnsFilterParse(filter_li),
      target_fqdn = fqdn_filter
        ? dnsFqdnFromRr(fqdn_filter, zone_name) + '.'
        : rr
          ? dnsFqdnFromRr(rr, zone_name) + '.'
          : '',
      out_li = []
    let offset = 0
    for (;;) {
      const qs = new URLSearchParams({
        limit: String(PAGE_LIMIT),
        offset: String(offset)
      })
      if (type) qs.set('type', String(type).toUpperCase())
      if (target_fqdn) {
        qs.set('name', target_fqdn)
        qs.set('search_mode', 'equal')
      }
      const data = await hwDnsReq(
          ak,
          sk,
          'GET',
          '/v2/zones/' + encodeURIComponent(zone_id) + '/recordsets?' + qs.toString(),
          undefined,
          opt_li
        ),
        rows = Array.isArray(data?.recordsets) ? data.recordsets : [],
        total = data?.metadata?.total_count
      if (!Array.isArray(data?.recordsets)) throw Error('Incomplete or pending DNS response')
      for (let i = 0; i < rows.length; ++i) out_li.push(toRecTuple(rows[i], zone_name))
      if (Number.isSafeInteger(total)) {
        if (out_li.length >= total) break
        if (!rows.length) throw Error('Incomplete or pending DNS response')
      } else if (rows.length < PAGE_LIMIT) {
        break
      }
      offset += rows.length
    }
    return out_li
  },
  hwUpsertRecord = async (ak, sk, domain, rec, opt_li = []) => {
    const [zone_id, zone_name] = await hwZoneResolve(ak, sk, domain, opt_li),
      type = String(rec[DNS_REC_TYPE] ?? '').toUpperCase(),
      fqdn = dnsFqdnFromRr(rec[DNS_REC_RR], rec[DNS_REC_NAME] || zone_name) + '.',
      ttl = Number(rec[DNS_REC_TTL] ?? 300),
      records = (rec[DNS_REC_VALUE_LI] ?? []).map((v) =>
        type === 'TXT' ? txtFormat(v) : String(v).trim()
      ),
      body = { name: fqdn, type, ttl, records }
    if (rec[DNS_REC_ID]) {
      const res = await hwDnsReq(
        ak,
        sk,
        'PUT',
        '/v2/zones/' +
          encodeURIComponent(zone_id) +
          '/recordsets/' +
          encodeURIComponent(rec[DNS_REC_ID]),
        body,
        opt_li
      )
      return [String(res?.id ?? rec[DNS_REC_ID]), true]
    }
    const existing_li = await hwListRecords(
        ak,
        sk,
        domain,
        [
          [FILTER_TYPE, type],
          [FILTER_NAME, fqdn.slice(0, -1)]
        ],
        opt_li
      ),
      cur = existing_li[0]
    if (cur) {
      if (cur[DNS_REC_TTL] === ttl && sameValues(type, cur[DNS_REC_VALUE_LI], records))
        return [cur[DNS_REC_ID], false]
      const res = await hwDnsReq(
        ak,
        sk,
        'PUT',
        '/v2/zones/' +
          encodeURIComponent(zone_id) +
          '/recordsets/' +
          encodeURIComponent(cur[DNS_REC_ID]),
        body,
        opt_li
      )
      return [String(res?.id ?? cur[DNS_REC_ID]), true]
    }
    const res = await hwDnsReq(
      ak,
      sk,
      'POST',
      '/v2/zones/' + encodeURIComponent(zone_id) + '/recordsets',
      body,
      opt_li
    )
    return [String(res?.id ?? ''), true]
  },
  hwDeleteRecord = async (ak, sk, domain, rec_id, opt_li = []) => {
    const [zone_id] = await hwZoneResolve(ak, sk, domain, opt_li)
    await hwDnsReq(
      ak,
      sk,
      'DELETE',
      '/v2/zones/' + encodeURIComponent(zone_id) + '/recordsets/' + encodeURIComponent(rec_id),
      undefined,
      opt_li
    )
    return true
  }
