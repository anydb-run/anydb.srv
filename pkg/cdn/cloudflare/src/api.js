// Cloudflare API v4 zone request helpers reusing @anydb.run/cloud-sign/cloudflare.
import { cfReq } from '@anydb.run/cloud-sign/cloudflare'

export const cfApi = cfReq,
  cfZoneCall = (token, zone_id, path, method = 'GET', body, fetch_impl = fetch, signal) =>
    cfReq(
      token,
      '/zones/' + zone_id + '/' + String(path).replace(/^\/+/, ''),
      method,
      body,
      fetch_impl,
      signal
    ),
  cfZoneOpen =
    (token, zone_id, fetch_impl = fetch) =>
    (path, method = 'GET', body, signal) =>
      cfZoneCall(token, zone_id, path, method, body, fetch_impl, signal)
