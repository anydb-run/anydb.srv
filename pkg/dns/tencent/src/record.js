// Tencent Cloud DNSPod paginated record listing, idempotent upsert, and deletion.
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
import { tcDnsCall } from './client.js'

const PAGE_SIZE = 100,
  RECORD_TTL = 600,
  LINE_DEFAULT = '默认',
  NO_DATA_CODE = 'ResourceNotFound.NoDataOfRecord',
  DUPLICATE_CODE_SET = new Set([
    'InvalidParameterValue.RecordExist',
    'FailedOperation.RecordExist'
  ]),
  recordIdArg = (rec_id) => {
    const num = Number(rec_id)
    return Number.isSafeInteger(num) && String(num) === String(rec_id) ? num : rec_id
  },
  toRecTuple = (item, clean_domain) => {
    const type = String(item.Type ?? '').toUpperCase(),
      rr = String(item.Name ?? '').trim() || '@',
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

export const tcRecordRawList = async (secret_id, secret_key, domain, rr = '', opt_li = []) => {
    const clean = domainClean(domain),
      row_li = []
    let total = null,
      offset = 0
    for (;;) {
      const payload = { Domain: clean, Offset: offset, Limit: PAGE_SIZE }
      if (rr) payload.Subdomain = rr
      let resp
      try {
        resp = await tcDnsCall(secret_id, secret_key, 'DescribeRecordList', payload, opt_li)
      } catch (err) {
        if (err?.code === NO_DATA_CODE && offset === 0) return []
        throw err
      }
      const page_li = resp.RecordList,
        count = resp.RecordCountInfo?.TotalCount
      if (!Array.isArray(page_li) || !Number.isSafeInteger(count) || count < 0)
        throw Error('Incomplete or pending DNS response')
      if (total === null) total = count
      else if (count !== total) throw Error('Incomplete or pending DNS response')
      if (page_li.length !== Math.min(PAGE_SIZE, total - row_li.length))
        throw Error('Incomplete or pending DNS response')
      row_li.push(...page_li)
      if (row_li.length >= total) return row_li
      offset += page_li.length
    }
  },
  tcListRecords = async (secret_id, secret_key, domain, filter_li = [], opt_li = []) => {
    const clean = domainClean(domain),
      [type, rr, fqdn_filter] = dnsFilterParse(filter_li),
      rr_want = fqdn_filter ? dnsRrFromFqdn(fqdn_filter, clean) : rr ? String(rr).trim() : '',
      upper_type = type ? String(type).toUpperCase() : '',
      raw_li = await tcRecordRawList(secret_id, secret_key, clean, rr_want, opt_li)
    return raw_li
      .filter((row) => {
        if (rr_want && String(row?.Name ?? '').toLowerCase() !== rr_want.toLowerCase()) return false
        if (upper_type && String(row?.Type ?? '').toUpperCase() !== upper_type) return false
        return true
      })
      .map((row) => toRecTuple(row, clean))
  },
  tcUpsertRecord = async (secret_id, secret_key, domain, rec, opt_li = []) => {
    const clean = domainClean(domain),
      rr = String(rec[DNS_REC_RR] ?? '@').trim() || '@',
      type = String(rec[DNS_REC_TYPE] ?? '').toUpperCase(),
      raw_val = rec[DNS_REC_VALUE_LI]?.[0] ?? '',
      value = type === 'TXT' ? txtUnquote(raw_val) : String(raw_val).trim(),
      ttl = Number(rec[DNS_REC_TTL] ?? RECORD_TTL),
      line = rec[DNS_REC_LINE] || LINE_DEFAULT
    if (rec[DNS_REC_ID]) {
      const res = await tcDnsCall(
        secret_id,
        secret_key,
        'ModifyRecord',
        {
          Domain: clean,
          RecordId: recordIdArg(rec[DNS_REC_ID]),
          SubDomain: rr,
          RecordType: type,
          RecordLine: line,
          Value: value,
          TTL: ttl
        },
        opt_li
      )
      return [String(res?.RecordId ?? rec[DNS_REC_ID]), true]
    }
    const existing_li = await tcListRecords(
        secret_id,
        secret_key,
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
      const res = await tcDnsCall(
        secret_id,
        secret_key,
        'ModifyRecord',
        {
          Domain: clean,
          RecordId: recordIdArg(same[DNS_REC_ID]),
          SubDomain: rr,
          RecordType: type,
          RecordLine: line,
          Value: value,
          TTL: ttl
        },
        opt_li
      )
      return [String(res?.RecordId ?? same[DNS_REC_ID]), true]
    }
    if (type === 'CNAME' && existing_li.length === 1) {
      const cur = existing_li[0],
        res = await tcDnsCall(
          secret_id,
          secret_key,
          'ModifyRecord',
          {
            Domain: clean,
            RecordId: recordIdArg(cur[DNS_REC_ID]),
            SubDomain: rr,
            RecordType: type,
            RecordLine: line,
            Value: value,
            TTL: ttl
          },
          opt_li
        )
      return [String(res?.RecordId ?? cur[DNS_REC_ID]), true]
    }
    try {
      const res = await tcDnsCall(
        secret_id,
        secret_key,
        'CreateRecord',
        {
          Domain: clean,
          SubDomain: rr,
          RecordType: type,
          RecordLine: line,
          Value: value,
          TTL: ttl
        },
        opt_li
      )
      return [String(res?.RecordId ?? ''), true]
    } catch (err) {
      if (DUPLICATE_CODE_SET.has(err?.code)) return ['', false]
      throw err
    }
  },
  tcDeleteRecord = async (secret_id, secret_key, domain, rec_id, opt_li = []) => {
    await tcDnsCall(
      secret_id,
      secret_key,
      'DeleteRecord',
      { Domain: domainClean(domain), RecordId: recordIdArg(rec_id) },
      opt_li
    )
    return true
  }
