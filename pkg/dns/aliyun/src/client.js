// Aliyun DNS ACS3-HMAC-SHA256 HTTP client with 429/5xx exponential backoff retry.
import { acs3Body, acs3Headers } from '@anydb.run/cloud-sign/acs3'
import { dnsOptParse, dnsRetryFetch } from '@anydb.run/dns/driver'

const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/,
  IDEMPOTENT_ACTION_RE = /^(Describe|Get|List|Update|Modify|Delete)/i,
  hostOf = (base) => {
    const raw = String(base || ALIYUN_DNS_HOST)
    return raw.startsWith('https://') || raw.startsWith('http://') ? new URL(raw).host : raw
  }

export const ALIYUN_DNS_HOST = 'alidns.aliyuncs.com',
  ALIYUN_DNS_VER = '2015-01-09',
  aliDnsCall = async (ak, sk, action, param_li = [], opt_li = []) => {
    const [base, fetch_impl, , , , , signal] = dnsOptParse(opt_li, ALIYUN_DNS_HOST),
      host = hostOf(base),
      body = acs3Body(param_li),
      retry_method = IDEMPOTENT_ACTION_RE.test(action) ? 'GET' : 'POST',
      res = await dnsRetryFetch(
        async () => {
          const headers = await acs3Headers(
            ak,
            sk,
            host,
            action,
            ALIYUN_DNS_VER,
            body,
            undefined,
            undefined,
            'POST',
            ''
          )
          return fetch_impl('https://' + host + '/', {
            method: 'POST',
            redirect: 'manual',
            headers,
            signal: signal ?? AbortSignal.timeout(15000),
            body: body || undefined
          })
        },
        opt_li,
        retry_method
      ),
      data = await res.json().catch(() => null)
    if (!data || (res.status >= 300 && res.status < 400)) {
      const err = Error('Invalid Aliyun response')
      err.status = res.status
      throw err
    }
    if (!res.ok) {
      const code = typeof data.Code === 'string' && CODE_RE.test(data.Code) ? data.Code : 'unknown',
        err = Error('Aliyun ' + action + ' failed (' + res.status + '): ' + code)
      err.code = code
      err.status = res.status
      throw err
    }
    return data
  }
