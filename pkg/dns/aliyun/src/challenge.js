// Safe multi-value TXT challenge reader/syncer for Aliyun DNS.
import { DNS_OPT_BASE, DNS_OPT_FETCH, DNS_OPT_SIGNAL } from '@anydb.run/dns/driver'
import { RR_ACME, txtUnquote } from '@anydb.run/dns/txt'
import { domainClean, txtFormat } from '@anydb.run/x509/domain'
import { ALIYUN_DNS_HOST, aliDnsCall } from './client.js'
import { aliRecordRawList } from './record.js'

const RECORD_TTL = 600,
  LINE_DEFAULT = 'default',
  challengeState = async (ak, sk, domain, rr, opt_li) => {
    const clean = domainClean(domain),
      target = String(rr),
      row_li = (await aliRecordRawList(ak, sk, clean, target, '', opt_li)).filter(
        (row) => String(row?.RR ?? '').toLowerCase() === target.toLowerCase()
      )
    if (row_li.some((row) => row.Type !== 'TXT')) throw Error('Ambiguous DNS challenge record')
    if (row_li.some((row) => row.Status === 'DISABLE' || (row.Line && row.Line !== LINE_DEFAULT)))
      throw Error('Incomplete or pending DNS response')
    const existing = [...new Set(row_li.map((row) => txtFormat(row.Value)))]
    return [clean, target, row_li, existing]
  },
  applySync = async (ak, sk, clean, target, row_li, add_li, drop_li, opt_li) => {
    const drop_set = new Set((drop_li ?? []).map(txtFormat)),
      drop_rows = row_li.filter((row) => drop_set.has(txtFormat(row.Value))),
      kept_set = new Set(
        row_li
          .filter((row) => !drop_set.has(txtFormat(row.Value)))
          .map((row) => txtFormat(row.Value))
      ),
      add_vals = [...new Set((add_li ?? []).map(txtFormat))].filter((val) => !kept_set.has(val))
    let changed = false
    for (let i = 0; i < drop_rows.length; ++i) {
      await aliDnsCall(ak, sk, 'DeleteDomainRecord', [['RecordId', drop_rows[i].RecordId]], opt_li)
      changed = true
    }
    for (let i = 0; i < add_vals.length; ++i) {
      try {
        await aliDnsCall(
          ak,
          sk,
          'AddDomainRecord',
          [
            ['DomainName', clean],
            ['RR', target],
            ['Type', 'TXT'],
            ['Value', txtUnquote(add_vals[i])],
            ['TTL', RECORD_TTL]
          ],
          opt_li
        )
        changed = true
      } catch (err) {
        if (err?.code !== 'DomainRecordDuplicate') throw err
      }
    }
    return changed
  }

export const aliReadTxt = async (ak, sk, domain, rr = RR_ACME, opt_li = []) => {
    const [, , , existing] = await challengeState(ak, sk, domain, rr, opt_li)
    return existing
  },
  aliSyncTxt = async (ak, sk, domain, rr = RR_ACME, add_li = [], drop_li = [], opt_li = []) => {
    const [clean, target, row_li] = await challengeState(ak, sk, domain, rr, opt_li)
    return applySync(ak, sk, clean, target, row_li, add_li, drop_li, opt_li)
  },
  aliyunDnsOpen =
    (ak, sk, host = ALIYUN_DNS_HOST, fetch_impl = fetch, opt_li = []) =>
    async (domain, rr, signal) => {
      const merged_opt = [
          [DNS_OPT_BASE, host],
          [DNS_OPT_FETCH, fetch_impl],
          ...opt_li,
          ...(signal ? [[DNS_OPT_SIGNAL, signal]] : [])
        ],
        [clean, target, row_li, existing] = await challengeState(ak, sk, domain, rr, merged_opt)
      return [
        existing,
        (add_li = [], drop_li = []) =>
          applySync(ak, sk, clean, target, row_li, add_li, drop_li, merged_opt)
      ]
    }
