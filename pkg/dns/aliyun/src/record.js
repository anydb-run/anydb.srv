// Aliyun DNS paginated record listing, idempotent upsert, and deletion.
import {
  DNS_REC_ID,
  DNS_REC_LINE,
  DNS_REC_RR,
  DNS_REC_TTL,
  DNS_REC_TYPE,
  DNS_REC_VALUE_LI,
  dnsFilterParse,
  dnsFqdnFromRr,
  dnsRecMake,
  dnsRrFromFqdn,
  FILTER_RR,
  FILTER_TYPE
} from '@anydb.run/dns/record'
import { txtUnquote } from '@anydb.run/dns/txt'
import { domainClean, txtFormat } from '@anydb.run/x509/domain'
import { aliDnsCall } from './client.js'

const PAGE_SIZE = 100,
  RECORD_TTL = 600,
  toRecTuple = (item, clean_domain) => {
    const type = String(item.Type ?? '').toUpperCase(),
      rr = String(item.RR ?? '').trim() || '@',
      val = type === 'TXT' ? txtFormat(item.Value) : String(item.Value ?? '').trim()
    return dnsRecMake(
      rr,
      type,
      [val],
      Number(item.TTL ?? RECORD_TTL),
      false,
      String(item.Line ?? ''),
      String(item.RecordId ?? ''),
      dnsFqdnFromRr(rr, clean_domain)
    )
  }

export const aliRecordRawList = async (
    ak,
    sk,
    domain,
    rr_keyword = '',
    type_keyword = '',
    opt_li = []
  ) => {
    const clean = domainClean(domain),
      row_li = []
    let total = null,
      page = 1
    for (;;) {
      const param_li = [
        ['DomainName', clean],
        ['PageNumber', page],
        ['PageSize', PAGE_SIZE]
      ]
      if (rr_keyword) param_li.push(['RRKeyWord', rr_keyword])
      if (type_keyword) param_li.push(['TypeKeyWord', type_keyword])
      const data = await aliDnsCall(ak, sk, 'DescribeDomainRecords', param_li, opt_li),
        page_li = data?.DomainRecords?.Record,
        count = data?.TotalCount
      if (!Array.isArray(page_li) || !Number.isSafeInteger(count) || count < 0)
        throw Error('Incomplete or pending DNS response')
      if (total === null) total = count
      else if (count !== total) throw Error('Incomplete or pending DNS response')
      if (page_li.length !== Math.min(PAGE_SIZE, total - row_li.length))
        throw Error('Incomplete or pending DNS response')
      row_li.push(...page_li)
      if (row_li.length >= total) return row_li
      ++page
    }
  },
  aliListRecords = async (ak, sk, domain, filter_li = [], opt_li = []) => {
    const clean = domainClean(domain),
      [type, rr, fqdn_filter] = dnsFilterParse(filter_li),
      rr_want = fqdn_filter ? dnsRrFromFqdn(fqdn_filter, clean) : rr ? String(rr).trim() : '',
      upper_type = type ? String(type).toUpperCase() : ''
    let raw_li
    try {
      raw_li = await aliRecordRawList(ak, sk, clean, rr_want, upper_type, opt_li)
    } catch (err) {
      if (err?.code === 'InvalidDomainName.NoExist') return []
      throw err
    }
    return raw_li
      .filter((row) => {
        if (rr_want && String(row?.RR ?? '').toLowerCase() !== rr_want.toLowerCase()) return false
        if (upper_type && String(row?.Type ?? '').toUpperCase() !== upper_type) return false
        return true
      })
      .map((row) => toRecTuple(row, clean))
  },
  aliUpsertRecord = async (ak, sk, domain, rec, opt_li = []) => {
    const clean = domainClean(domain),
      rr = String(rec[DNS_REC_RR] ?? '@').trim() || '@',
      type = String(rec[DNS_REC_TYPE] ?? '').toUpperCase(),
      raw_val = rec[DNS_REC_VALUE_LI]?.[0] ?? '',
      value = type === 'TXT' ? txtUnquote(raw_val) : String(raw_val).trim(),
      ttl = Number(rec[DNS_REC_TTL] ?? RECORD_TTL),
      line = rec[DNS_REC_LINE] || 'default'
    if (rec[DNS_REC_ID]) {
      const res = await aliDnsCall(
        ak,
        sk,
        'UpdateDomainRecord',
        [
          ['RecordId', rec[DNS_REC_ID]],
          ['RR', rr],
          ['Type', type],
          ['Value', value],
          ['TTL', ttl],
          ['Line', line]
        ],
        opt_li
      )
      return [String(res?.RecordId ?? rec[DNS_REC_ID]), true]
    }
    const existing_li = await aliListRecords(
        ak,
        sk,
        clean,
        [
          [FILTER_TYPE, type],
          [FILTER_RR, rr]
        ],
        opt_li
      ),
      norm_val = type === 'TXT' ? txtFormat(value) : value,
      same = existing_li.find((item) => item[DNS_REC_VALUE_LI][0] === norm_val)
    if (same) {
      if (same[DNS_REC_TTL] === ttl) return [same[DNS_REC_ID], false]
      const res = await aliDnsCall(
        ak,
        sk,
        'UpdateDomainRecord',
        [
          ['RecordId', same[DNS_REC_ID]],
          ['RR', rr],
          ['Type', type],
          ['Value', value],
          ['TTL', ttl],
          ['Line', line]
        ],
        opt_li
      )
      return [String(res?.RecordId ?? same[DNS_REC_ID]), true]
    }
    if (type === 'CNAME' && existing_li.length === 1) {
      const cur = existing_li[0],
        res = await aliDnsCall(
          ak,
          sk,
          'UpdateDomainRecord',
          [
            ['RecordId', cur[DNS_REC_ID]],
            ['RR', rr],
            ['Type', type],
            ['Value', value],
            ['TTL', ttl],
            ['Line', line]
          ],
          opt_li
        )
      return [String(res?.RecordId ?? cur[DNS_REC_ID]), true]
    }
    try {
      const res = await aliDnsCall(
        ak,
        sk,
        'AddDomainRecord',
        [
          ['DomainName', clean],
          ['RR', rr],
          ['Type', type],
          ['Value', value],
          ['TTL', ttl],
          ['Line', line]
        ],
        opt_li
      )
      return [String(res?.RecordId ?? ''), true]
    } catch (err) {
      if (err?.code === 'DomainRecordDuplicate') return ['', false]
      throw err
    }
  },
  aliDeleteRecord = async (ak, sk, _domain, rec_id, opt_li = []) => {
    await aliDnsCall(ak, sk, 'DeleteDomainRecord', [['RecordId', rec_id]], opt_li)
    return true
  }
