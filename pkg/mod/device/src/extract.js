// Request environment extraction and single-RTT device_touch tracking.
import cookieGet from '@anydb.run/cookie/get'
import cookieSet from '@anydb.run/cookie/set'
import ipRead from '@anydb.run/mod/device/ip'
import { schemaTable } from '@anydb.run/pg/schema'
import { b64Url32Dec, b64UrlEnc } from '../../src/b64url.js'

export { ipRead }

export const DEV_ID = 0,
  DEV_ENV_ID = 1,
  DEV_SET_COOKIE = 2

const COOKIE_NAME = 'dt',
  UA_MAX_LEN = 1024,
  TOKEN_LEN = 32,
  ENC = new TextEncoder(),
  hash16 = async (text) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', ENC.encode(text))).subarray(0, 16)

export const deviceResolve = async (query, schema, req) => {
  const headers = req.headers,
    ua = (headers.get('user-agent') ?? '').slice(0, UA_MAX_LEN),
    ip = ipRead(req),
    tz = (headers.get('x-tz') ?? '').slice(0, 64),
    lang = (headers.get('accept-language') ?? '').slice(0, 64),
    ua_hash = await hash16(ua),
    env_hash = await hash16((ip ?? '') + '\n' + tz + '\n' + lang + '\n' + ua_hash.toHex()),
    token = b64Url32Dec(cookieGet(req, COOKIE_NAME)),
    new_token = crypto.getRandomValues(new Uint8Array(TOKEN_LEN)),
    [[device_id, env_id, is_new]] = await query(
      'SELECT device_id::text AS device_id, env_id::text AS env_id, is_new FROM ' +
        schemaTable(schema, 'device_touch') +
        '($1::hash32, $2::hash32, $3::hash16, $4, $5::hash16, $6::inet, $7, $8)',
      [token, new_token, ua_hash, ua, env_hash, ip, tz, lang],
      [
        ['device_id', BigInt],
        ['env_id', BigInt]
      ]
    ),
    set_cookie = is_new ? cookieSet(COOKIE_NAME, b64UrlEnc(new_token)) : ''
  return [device_id, env_id, set_cookie]
}
