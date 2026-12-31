// Unified Huawei Cloud DNS driver adapter for @anydb.run/dns/driver.
import { DNS_OPT_SIGNAL } from '@anydb.run/dns/driver'
import { hwReadTxt, hwSyncTxt, huaweiDnsOpen } from './challenge.js'
import { HUAWEI_DNS_BASE } from './client.js'
import { hwDeleteRecord, hwListRecords, hwUpsertRecord } from './record.js'

const withSignal = (opt_li, signal) => (signal ? [...opt_li, [DNS_OPT_SIGNAL, signal]] : opt_li)

export const huaweiDnsDriver = (ak, sk, opt_li = []) => [
  (domain, rr, signal) => hwReadTxt(ak, sk, domain, rr, withSignal(opt_li, signal)),
  (domain, rr, add_li, drop_li, signal) =>
    hwSyncTxt(ak, sk, domain, rr, add_li, drop_li, withSignal(opt_li, signal)),
  (domain, filter_li, signal) =>
    hwListRecords(ak, sk, domain, filter_li, withSignal(opt_li, signal)),
  (domain, rec, signal) => hwUpsertRecord(ak, sk, domain, rec, withSignal(opt_li, signal)),
  (domain, rec_id, signal) => hwDeleteRecord(ak, sk, domain, rec_id, withSignal(opt_li, signal)),
  huaweiDnsOpen(ak, sk, HUAWEI_DNS_BASE, fetch, opt_li)
]
