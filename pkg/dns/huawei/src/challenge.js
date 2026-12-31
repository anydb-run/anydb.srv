// Safe multi-value TXT challenge reader/syncer for Huawei Cloud DNS v2.
import { DNS_OPT_BASE, DNS_OPT_FETCH, DNS_OPT_SIGNAL } from '@anydb.run/dns/driver'
import { dnsFqdnFromRr } from '@anydb.run/dns/record'
import { RR_ACME, txtSetMerge } from '@anydb.run/dns/txt'
import { txtFormat } from '@anydb.run/x509/domain'
import { HUAWEI_DNS_BASE, HW_LINE_DEFAULT, hwDnsReq, hwZoneId } from './client.js'

const CHALLENGE_TTL = 60,
  challengeState = async (ak, sk, domain, rr, opt_li) => {
    const name = dnsFqdnFromRr(rr, domain) + '.',
      zone = await hwZoneId(ak, sk, domain, opt_li),
      base_path = '/v2/zones/' + encodeURIComponent(zone) + '/recordsets',
      data = await hwDnsReq(
        ak,
        sk,
        'GET',
        base_path + '?name=' + encodeURIComponent(name) + '&search_mode=equal',
        undefined,
        opt_li
      ),
      rows = (data?.recordsets ?? []).filter((row) => String(row.name ?? '').toLowerCase() === name)
    if (
      data?.metadata?.total_count > rows.length ||
      rows.some((row) => row.status !== 'ACTIVE' || (row.line && row.line !== HW_LINE_DEFAULT))
    )
      throw Error('Incomplete or pending DNS response')
    const [row, extra] = rows.filter((item) => item.type === 'TXT')
    if (extra || rows.some((item) => item.type === 'CNAME') || row?.weight > 1)
      throw Error('Ambiguous DNS challenge record')
    const existing = (row?.records ?? []).map(txtFormat)
    return [base_path, name, row, existing]
  },
  applySync = async (ak, sk, base_path, name, row, existing, add_li, drop_li, opt_li) => {
    const [changed, records] = txtSetMerge(existing, add_li ?? [], drop_li ?? [])
    if (!changed) return false
    if (!records.length) {
      await hwDnsReq(
        ak,
        sk,
        'DELETE',
        base_path + '/' + encodeURIComponent(row.id),
        undefined,
        opt_li
      )
    } else {
      await hwDnsReq(
        ak,
        sk,
        row ? 'PUT' : 'POST',
        row ? base_path + '/' + encodeURIComponent(row.id) : base_path,
        {
          name,
          type: 'TXT',
          records,
          ttl: row?.ttl ?? CHALLENGE_TTL,
          description: row?.description
        },
        opt_li
      )
    }
    return true
  }

export const hwReadTxt = async (ak, sk, domain, rr = RR_ACME, opt_li = []) => {
    const [, , , existing] = await challengeState(ak, sk, domain, rr, opt_li)
    return existing
  },
  hwSyncTxt = async (ak, sk, domain, rr = RR_ACME, add_li = [], drop_li = [], opt_li = []) => {
    const [base_path, name, row, existing] = await challengeState(ak, sk, domain, rr, opt_li)
    return applySync(ak, sk, base_path, name, row, existing, add_li, drop_li, opt_li)
  },
  huaweiDnsOpen =
    (ak, sk, base = HUAWEI_DNS_BASE, fetch_impl = fetch, opt_li = []) =>
    async (domain, rr, signal) => {
      const merged_opt = [
          [DNS_OPT_BASE, base],
          [DNS_OPT_FETCH, fetch_impl],
          ...opt_li,
          ...(signal ? [[DNS_OPT_SIGNAL, signal]] : [])
        ],
        [base_path, name, row, existing] = await challengeState(ak, sk, domain, rr, merged_opt)
      return [
        existing,
        (add_li = [], drop_li = []) =>
          applySync(ak, sk, base_path, name, row, existing, add_li, drop_li, merged_opt)
      ]
    }
