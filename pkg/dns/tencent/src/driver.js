// Unified Tencent Cloud DNSPod driver adapter for @anydb.run/dns/driver.
import { DNS_OPT_SIGNAL } from '@anydb.run/dns/driver'
import { tcReadTxt, tcSyncTxt, tencentDnsOpen } from './challenge.js'
import { TENCENT_DNS_HOST } from './client.js'
import { tcDeleteRecord, tcListRecords, tcUpsertRecord } from './record.js'

const withSignal = (opt_li, signal) => (signal ? [...opt_li, [DNS_OPT_SIGNAL, signal]] : opt_li)

export const tencentDnsDriver = (secret_id, secret_key, opt_li = []) => [
  (domain, rr, signal) => tcReadTxt(secret_id, secret_key, domain, rr, withSignal(opt_li, signal)),
  (domain, rr, add_li, drop_li, signal) =>
    tcSyncTxt(secret_id, secret_key, domain, rr, add_li, drop_li, withSignal(opt_li, signal)),
  (domain, filter_li, signal) =>
    tcListRecords(secret_id, secret_key, domain, filter_li, withSignal(opt_li, signal)),
  (domain, rec, signal) =>
    tcUpsertRecord(secret_id, secret_key, domain, rec, withSignal(opt_li, signal)),
  (domain, rec_id, signal) =>
    tcDeleteRecord(secret_id, secret_key, domain, rec_id, withSignal(opt_li, signal)),
  tencentDnsOpen(secret_id, secret_key, TENCENT_DNS_HOST, fetch, opt_li)
]
