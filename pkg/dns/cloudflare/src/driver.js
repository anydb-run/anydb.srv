// Unified Cloudflare DNS driver adapter for @anydb.run/dns/driver.
import { DNS_OPT_SIGNAL } from '@anydb.run/dns/driver'
import { cfChallengeOpen, cfReadTxt, cfSyncTxt } from './challenge.js'
import { cfDeleteRecord, cfListRecords, cfUpsertRecord } from './record.js'

const withSignal = (opt_li, signal) => (signal ? [...opt_li, [DNS_OPT_SIGNAL, signal]] : opt_li)

export const cfDnsDriver = (token, opt_li = []) => [
  (domain, rr, signal) => cfReadTxt(token, domain, rr, withSignal(opt_li, signal)),
  (domain, rr, add_li, drop_li, signal) =>
    cfSyncTxt(token, domain, rr, add_li, drop_li, withSignal(opt_li, signal)),
  (domain, filter_li, signal) =>
    cfListRecords(token, domain, filter_li, withSignal(opt_li, signal)),
  (domain, rec, signal) => cfUpsertRecord(token, domain, rec, withSignal(opt_li, signal)),
  (domain, rec_id, signal) => cfDeleteRecord(token, domain, rec_id, withSignal(opt_li, signal)),
  cfChallengeOpen(token, opt_li)
]
