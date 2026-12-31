// Stateless PostgreSQL-backed captcha issue, verify, and atomic token guard via PG functions.
import cookieGet from '@anydb.run/cookie/get'
import cookieRm from '@anydb.run/cookie/rm'
import cookieSet from '@anydb.run/cookie/set'
import { schemaTable } from '@anydb.run/pg/schema'
import { b64Url32Dec, b64UrlEnc } from '../../src/b64url.js'
import { ID_SIZE, MAX_ANSWER_SIZE, MIN_ANSWER_SIZE, TTL_MS } from '../runtime/rule.js'

export const CAP_OK = 0,
  CAP_COOKIE = 1,
  CAP_MIME = 'application/octet-stream'

const CAP_COOKIE_NAME = 'cap',
  CAP_HEADER = 'x-captcha-token',
  TOKEN_TTL_SEC = 120,
  TOKEN_BYTES = 32,
  PRUNE_LIMIT = 64,
  empty = (status, headers) => new Response(null, { status, headers })

export const captchaIssue = async (query, schema, device_id, challenge_build) => {
    const [id, entropy, packet] = challenge_build()
    await query(
      'SELECT ' +
        schemaTable(schema, 'captcha_issue_create') +
        '($1::hash16, $2::hash32, $3::u64, $4::bigint, $5::int)',
      [id, entropy, device_id ?? 0, TTL_MS, PRUNE_LIMIT]
    )
    return new Response(packet, {
      status: 200,
      headers: {
        'content-type': CAP_MIME,
        'cache-control': 'no-store'
      }
    })
  },
  captchaVerify = async (query, schema, device_id, req, answer_verify) => {
    const headers = req.headers
    if (headers.get('content-type') !== CAP_MIME || headers.has('content-encoding'))
      return empty(415)
    const len_raw = headers.get('content-length')
    if (len_raw === null) return empty(411)
    const size = Number(len_raw)
    if (!Number.isInteger(size) || size < ID_SIZE) return empty(400)
    if (size > MAX_ANSWER_SIZE) return empty(413)
    const packet = new Uint8Array(await req.arrayBuffer())
    if (packet.length !== size || size < MIN_ANSWER_SIZE) return empty(400)
    const id = packet.subarray(0, ID_SIZE),
      [row] = await query(
        'SELECT entropy, elapsed_ms FROM ' +
          schemaTable(schema, 'captcha_issue_take') +
          '($1::hash16, $2::u64)',
        [id, device_id ?? 0]
      )
    if (!row) return empty(422)
    const [entropy, elapsed_ms] = row
    if (!answer_verify(id, entropy, packet, Number(elapsed_ms))) return empty(422)
    const token = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)),
      token_b64 = b64UrlEnc(token)
    await query(
      'SELECT ' +
        schemaTable(schema, 'captcha_token_mint') +
        '($1::hash32, $2::u64, $3::bigint, $4::int)',
      [token, device_id ?? 0, TOKEN_TTL_SEC, PRUNE_LIMIT]
    )
    return empty(204, {
      'cache-control': 'no-store',
      'set-cookie': cookieSet(CAP_COOKIE_NAME, token_b64, TOKEN_TTL_SEC),
      [CAP_HEADER]: token_b64
    })
  },
  captchaConsume = async (query, schema, device_id, req) => {
    const raw = cookieGet(req, CAP_COOKIE_NAME) || req.headers.get(CAP_HEADER)?.trim() || '',
      token = b64Url32Dec(raw)
    if (!token) return [false, cookieRm(CAP_COOKIE_NAME)]
    const [[ok]] = await query(
      'SELECT ' + schemaTable(schema, 'captcha_token_consume') + '($1::hash32, $2::u64)',
      [token, device_id ?? 0]
    )
    return [Boolean(ok), cookieRm(CAP_COOKIE_NAME)]
  }
