// Pure WebCrypto AWS S3 SigV4 presigned PUT and HEAD helpers.
import { b64Url32Dec, b64UrlEnc } from '../../src/b64url.js'

export const S3_ENDPOINT = 0,
  S3_REGION = 1,
  S3_BUCKET = 2,
  S3_ACCESS_KEY = 3,
  S3_SECRET_KEY = 4

const ENC = new TextEncoder(),
  SERVICE = 's3',
  EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  hexOf = (buf) => (buf instanceof Uint8Array ? buf : new Uint8Array(buf)).toHex(),
  sha256Hex = async (data) =>
    hexOf(
      await crypto.subtle.digest('SHA-256', typeof data === 'string' ? ENC.encode(data) : data)
    ),
  hmacRaw = async (key, data) => {
    const crypto_key = await crypto.subtle.importKey(
      'raw',
      typeof key === 'string' ? ENC.encode(key) : key,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    )
    return new Uint8Array(
      await crypto.subtle.sign(
        'HMAC',
        crypto_key,
        typeof data === 'string' ? ENC.encode(data) : data
      )
    )
  },
  stampNow = () => {
    const full = new Date().toISOString().replaceAll(/[-:]/g, '').slice(0, 15) + 'Z'
    return [full, full.slice(0, 8)]
  },
  signingKey = async (secret, day, region) => {
    const k_date = await hmacRaw('AWS4' + secret, day),
      k_region = await hmacRaw(k_date, region),
      k_service = await hmacRaw(k_region, SERVICE)
    return hmacRaw(k_service, 'aws4_request')
  }

export const hashB64ToBytes = (text) => {
    const out = b64Url32Dec(text)
    if (!out) throw Error('Invalid SHA-256 base64url hash')
    return out
  },
  bytesToHashB64 = b64UrlEnc,
  bytesToHex = (bytes) => hexOf(bytes),
  s3PresignPut = async (cfg, key, sha256_hex, mime, expires_sec = 300) => {
    const [endpoint, region, bucket, access_key, secret_key] = cfg,
      base = new URL(endpoint),
      [amz_date, day] = stampNow(),
      scope = day + '/' + region + '/' + SERVICE + '/aws4_request',
      canonical_uri = '/' + bucket + '/' + key,
      query_li = [
        ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
        ['X-Amz-Credential', access_key + '/' + scope],
        ['X-Amz-Date', amz_date],
        ['X-Amz-Expires', String(expires_sec)],
        ['X-Amz-SignedHeaders', 'content-type;host;x-amz-content-sha256']
      ],
      canonical_qs = query_li
        .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
        .join('&'),
      canonical_headers =
        'content-type:' +
        mime +
        '\nhost:' +
        base.host +
        '\nx-amz-content-sha256:' +
        sha256_hex +
        '\n',
      canonical_req =
        'PUT\n' +
        canonical_uri +
        '\n' +
        canonical_qs +
        '\n' +
        canonical_headers +
        '\ncontent-type;host;x-amz-content-sha256\n' +
        sha256_hex,
      string_to_sign =
        'AWS4-HMAC-SHA256\n' + amz_date + '\n' + scope + '\n' + (await sha256Hex(canonical_req)),
      sig = hexOf(await hmacRaw(await signingKey(secret_key, day, region), string_to_sign))
    return (
      endpoint.replace(/\/+$/, '') + canonical_uri + '?' + canonical_qs + '&X-Amz-Signature=' + sig
    )
  },
  s3Head = async (cfg, key, fetch_fn = fetch) => {
    const [endpoint, region, bucket, access_key, secret_key] = cfg,
      base = new URL(endpoint),
      [amz_date, day] = stampNow(),
      canonical_uri = '/' + bucket + '/' + key,
      canonical_headers =
        'host:' +
        base.host +
        '\nx-amz-content-sha256:' +
        EMPTY_SHA256 +
        '\nx-amz-date:' +
        amz_date +
        '\n',
      signed_headers = 'host;x-amz-content-sha256;x-amz-date',
      canonical_req =
        'HEAD\n' +
        canonical_uri +
        '\n\n' +
        canonical_headers +
        '\n' +
        signed_headers +
        '\n' +
        EMPTY_SHA256,
      scope = day + '/' + region + '/' + SERVICE + '/aws4_request',
      string_to_sign =
        'AWS4-HMAC-SHA256\n' + amz_date + '\n' + scope + '\n' + (await sha256Hex(canonical_req)),
      sig = hexOf(await hmacRaw(await signingKey(secret_key, day, region), string_to_sign)),
      res = await fetch_fn(endpoint.replace(/\/+$/, '') + canonical_uri, {
        method: 'HEAD',
        headers: {
          'x-amz-content-sha256': EMPTY_SHA256,
          'x-amz-date': amz_date,
          authorization:
            'AWS4-HMAC-SHA256 Credential=' +
            access_key +
            '/' +
            scope +
            ', SignedHeaders=' +
            signed_headers +
            ', Signature=' +
            sig
        }
      })
    if (res.status === 404) return [false, 0]
    if (!res.ok) throw Error('S3 HEAD failed HTTP ' + res.status)
    return [true, Number(res.headers.get('content-length') ?? 0)]
  }
