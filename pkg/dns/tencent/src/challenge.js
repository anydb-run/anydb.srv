// Safe multi-value TXT challenge reader/syncer for Tencent Cloud DNSPod.
import { DNS_OPT_BASE, DNS_OPT_FETCH, DNS_OPT_SIGNAL } from '@anydb.run/dns/driver'
import { RR_ACME, txtUnquote } from '@anydb.run/dns/txt'
import { domainClean, txtFormat } from '@anydb.run/x509/domain'
import { tcDnsCall, TENCENT_DNS_HOST } from './client.js'
import { tcRecordRawList } from './record.js'

const RECORD_TTL = 600,
  LINE_DEFAULT = '默认',
  DUPLICATE_CODE_SET = new Set([
    'InvalidParameterValue.RecordExist',
    'FailedOperation.RecordExist'
  ]),
  challengeState = async (secret_id, secret_key, domain, rr, opt_li) => {
    const clean = domainClean(domain),
      target = String(rr),
      row_li = (await tcRecordRawList(secret_id, secret_key, clean, target, opt_li)).filter(
        (row) => String(row?.Name ?? '').toLowerCase() === target.toLowerCase()
      )
    if (row_li.some((row) => row.Type !== 'TXT')) throw Error('Ambiguous DNS challenge record')
    if (row_li.some((row) => row.Status === 'DISABLE' || (row.Line && row.Line !== LINE_DEFAULT)))
      throw Error('Incomplete or pending DNS response')
    const existing = [...new Set(row_li.map((row) => txtFormat(row.Value)))]
    return [clean, target, row_li, existing]
  },
  applySync = async (secret_id, secret_key, clean, target, row_li, add_li, drop_li, opt_li) => {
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
      await tcDnsCall(
        secret_id,
        secret_key,
        'DeleteRecord',
        { Domain: clean, RecordId: drop_rows[i].RecordId },
        opt_li
      )
      changed = true
    }
    for (let i = 0; i < add_vals.length; ++i) {
      try {
        await tcDnsCall(
          secret_id,
          secret_key,
          'CreateRecord',
          {
            Domain: clean,
            SubDomain: target,
            RecordType: 'TXT',
            RecordLine: LINE_DEFAULT,
            Value: txtUnquote(add_vals[i]),
            TTL: RECORD_TTL
          },
          opt_li
        )
        changed = true
      } catch (err) {
        if (!DUPLICATE_CODE_SET.has(err?.code)) throw err
      }
    }
    return changed
  }

export const tcReadTxt = async (secret_id, secret_key, domain, rr = RR_ACME, opt_li = []) => {
    const [, , , existing] = await challengeState(secret_id, secret_key, domain, rr, opt_li)
    return existing
  },
  tcSyncTxt = async (
    secret_id,
    secret_key,
    domain,
    rr = RR_ACME,
    add_li = [],
    drop_li = [],
    opt_li = []
  ) => {
    const [clean, target, row_li] = await challengeState(secret_id, secret_key, domain, rr, opt_li)
    return applySync(secret_id, secret_key, clean, target, row_li, add_li, drop_li, opt_li)
  },
  tencentDnsOpen =
    (secret_id, secret_key, host = TENCENT_DNS_HOST, fetch_impl = fetch, opt_li = []) =>
    async (domain, rr, signal) => {
      const merged_opt = [
          [DNS_OPT_BASE, host],
          [DNS_OPT_FETCH, fetch_impl],
          ...opt_li,
          ...(signal ? [[DNS_OPT_SIGNAL, signal]] : [])
        ],
        [clean, target, row_li, existing] = await challengeState(
          secret_id,
          secret_key,
          domain,
          rr,
          merged_opt
        )
      return [
        existing,
        (add_li = [], drop_li = []) =>
          applySync(secret_id, secret_key, clean, target, row_li, add_li, drop_li, merged_opt)
      ]
    }
