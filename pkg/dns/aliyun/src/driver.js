// Unified Aliyun DNS driver adapter for @anydb.run/dns/driver.
import { DNS_OPT_SIGNAL } from '@anydb.run/dns/driver'
import { aliReadTxt, aliSyncTxt, aliyunDnsOpen } from './challenge.js'
import { ALIYUN_DNS_HOST } from './client.js'
import { aliDeleteRecord, aliListRecords, aliUpsertRecord } from './record.js'

const withSignal = (opt_li, signal) => (signal ? [...opt_li, [DNS_OPT_SIGNAL, signal]] : opt_li)

export const aliyunDnsDriver = (ak, sk, opt_li = []) => [
  (domain, rr, signal) => aliReadTxt(ak, sk, domain, rr, withSignal(opt_li, signal)),
  (domain, rr, add_li, drop_li, signal) =>
    aliSyncTxt(ak, sk, domain, rr, add_li, drop_li, withSignal(opt_li, signal)),
  (domain, filter_li, signal) =>
    aliListRecords(ak, sk, domain, filter_li, withSignal(opt_li, signal)),
  (domain, rec, signal) => aliUpsertRecord(ak, sk, domain, rec, withSignal(opt_li, signal)),
  (domain, rec_id, signal) => aliDeleteRecord(ak, sk, domain, rec_id, withSignal(opt_li, signal)),
  aliyunDnsOpen(ak, sk, ALIYUN_DNS_HOST, fetch, opt_li)
]
