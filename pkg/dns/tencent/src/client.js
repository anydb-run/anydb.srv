// Tencent Cloud DNSPod TC3-HMAC-SHA256 HTTP client with 429/5xx exponential backoff retry.
import { TC3_HEADER_THREE, tc3Authorization } from '@anydb.run/cloud-sign/tc3'
import { dnsOptParse, dnsRetryFetch } from '@anydb.run/dns/driver'

const CONTENT_TYPE = 'application/json; charset=utf-8',
  DNS_SERVICE = 'dnspod',
  IDEMPOTENT_ACTION_RE = /^(Describe|Get|List|Modify|Update|Delete)/i,
  hostOf = (base) => {
    const raw = String(base || TENCENT_DNS_HOST)
    return raw.startsWith('https://') || raw.startsWith('http://') ? new URL(raw).host : raw
  }

export const TENCENT_DNS_HOST = 'dnspod.tencentcloudapi.com',
  TENCENT_DNS_VER = '2021-03-23',
  tcDnsCall = async (secret_id, secret_key, action, payload = {}, opt_li = [], now_ms = null) => {
    const [base, fetch_impl, , , , , signal] = dnsOptParse(opt_li, TENCENT_DNS_HOST),
      host = hostOf(base),
      body = JSON.stringify(payload),
      retry_method = IDEMPOTENT_ACTION_RE.test(action) ? 'GET' : 'POST',
      res = await dnsRetryFetch(
        async () => {
          const timestamp_sec = Math.floor((now_ms ?? Date.now()) / 1000),
            auth = await tc3Authorization(
              secret_id,
              secret_key,
              DNS_SERVICE,
              action,
              body,
              timestamp_sec,
              host,
              CONTENT_TYPE,
              TC3_HEADER_THREE
            )
          return fetch_impl('https://' + host + '/', {
            method: 'POST',
            headers: [
              ['content-type', CONTENT_TYPE],
              ['host', host],
              ['x-tc-action', action],
              ['x-tc-version', TENCENT_DNS_VER],
              ['x-tc-timestamp', String(timestamp_sec)],
              ['authorization', auth]
            ],
            body,
            redirect: 'manual',
            signal: signal ?? AbortSignal.timeout(10000)
          })
        },
        opt_li,
        retry_method
      ),
      text = await res.text()
    let parsed = null
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = null
      }
    } else if (res.ok) {
      parsed = {}
    }
    const resp = parsed?.Response,
      api_err = resp?.Error
    if (api_err) {
      const err = Error('Tencent DNS ' + action + ' failed: ' + (api_err.Code ?? 'UnknownError'))
      err.code = api_err.Code
      err.status = res.status
      throw err
    }
    if (!res.ok || !resp) {
      const err = Error('Tencent DNS ' + action + ' failed (' + res.status + ')')
      err.status = res.status
      throw err
    }
    return resp
  }
