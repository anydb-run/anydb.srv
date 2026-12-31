// Safe multi-value TXT challenge reader/syncer for _acme-challenge and _cf-custom-hostname on Cloudflare.
import { DNS_OPT_SIGNAL } from '@anydb.run/dns/driver'
import {
  DNS_REC_ID,
  DNS_REC_TYPE,
  DNS_REC_VALUE_LI,
  dnsFqdnFromRr,
  FILTER_NAME
} from '@anydb.run/dns/record'
import { RR_ACME, txtUnquote } from '@anydb.run/dns/txt'
import { txtFormat } from '@anydb.run/x509/domain'
import { cfListRecords } from './record.js'
import { cfApiCall, cfZoneResolve } from './zone.js'

const CHALLENGE_TTL = 60,
  challengeRows = async (token, domain, rr, opt_li) => {
    const [zone_id] = await cfZoneResolve(token, domain, opt_li),
      fqdn = dnsFqdnFromRr(rr, domain),
      row_li = await cfListRecords(token, domain, [[FILTER_NAME, fqdn]], opt_li)
    if (row_li.some((row) => row[DNS_REC_TYPE] === 'CNAME'))
      throw Error('Ambiguous DNS challenge record')
    const txt_li = row_li
      .filter((row) => row[DNS_REC_TYPE] === 'TXT')
      .map((row) => [row[DNS_REC_ID], txtFormat(row[DNS_REC_VALUE_LI][0] ?? '')])
    return [zone_id, fqdn, txt_li]
  }

export const cfReadTxt = async (token, domain, rr = RR_ACME, opt_li = []) => {
    const [, , txt_li] = await challengeRows(token, domain, rr, opt_li)
    return [...new Set(txt_li.map(([, val]) => val))]
  },
  cfSyncTxt = async (token, domain, rr = RR_ACME, add_li = [], drop_li = [], opt_li = []) => {
    const [zone_id, fqdn, txt_li] = await challengeRows(token, domain, rr, opt_li),
      drop_set = new Set((drop_li ?? []).map(txtFormat)),
      drop_rows = txt_li.filter(([, val]) => drop_set.has(val)),
      kept_set = new Set(txt_li.filter(([, val]) => !drop_set.has(val)).map(([, val]) => val)),
      add_vals = [...new Set((add_li ?? []).map(txtFormat))].filter((val) => !kept_set.has(val))
    if (!drop_rows.length && !add_vals.length) return false
    for (let i = 0; i < drop_rows.length; ++i) {
      await cfApiCall(
        token,
        '/zones/' +
          encodeURIComponent(zone_id) +
          '/dns_records/' +
          encodeURIComponent(drop_rows[i][0]),
        'DELETE',
        undefined,
        opt_li
      )
    }
    for (let i = 0; i < add_vals.length; ++i) {
      await cfApiCall(
        token,
        '/zones/' + encodeURIComponent(zone_id) + '/dns_records',
        'POST',
        {
          type: 'TXT',
          name: fqdn,
          content: txtUnquote(add_vals[i]),
          ttl: CHALLENGE_TTL,
          proxied: false
        },
        opt_li
      )
    }
    return true
  },
  cfChallengeOpen =
    (token, opt_li = []) =>
    async (domain, rr, signal) => {
      const merged_opt = signal ? [...opt_li, [DNS_OPT_SIGNAL, signal]] : opt_li,
        existing = await cfReadTxt(token, domain, rr, merged_opt)
      return [
        existing,
        (add_li = [], drop_li = []) => cfSyncTxt(token, domain, rr, add_li, drop_li, merged_opt)
      ]
    }
