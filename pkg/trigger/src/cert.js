// Typed cert.* event validation (forbidding plaintext private keys) and cert_version idempotency guard.
import { eventMeta, eventPayloadParse, EV_KIND, EV_SOURCE_PATH } from './envelope.js'

const CERT_SOURCE_PREFIX = 'sys/cert/',
  FORBIDDEN_KEY_SET = new Set([
    'private_key',
    'priv_key',
    'key_pem',
    'privateKey',
    'pem_key',
    'secret',
    'ssl_pri',
    'CertificatePrivateKey'
  ]),
  PRIVATE_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  DOMAIN_TRAIL_RE = /\.+$/,
  cleanDomain = (raw) =>
    String(raw ?? '')
      .trim()
      .replace(DOMAIN_TRAIL_RE, '')
      .toLowerCase(),
  noPrivateKeyCheck = (obj) => {
    for (const [k, v] of Object.entries(obj)) {
      if (FORBIDDEN_KEY_SET.has(k))
        throw Error('Forbidden plaintext private key field in cert event: ' + k)
      if (typeof v === 'string' && PRIVATE_PEM_RE.test(v))
        throw Error('Forbidden plaintext private key material in cert event')
    }
  }

export const CERT_EVT_ISSUED = 'cert.issued',
  CERT_EVT_RENEWED = 'cert.renewed',
  CERT_EVT_EXPIRING = 'cert.expiring',
  CERT_EVT_FAILED = 'cert.failed',
  CERT_EVT_KIND_LI = [CERT_EVT_ISSUED, CERT_EVT_RENEWED, CERT_EVT_EXPIRING, CERT_EVT_FAILED],
  CERT_EV_KIND = 0,
  CERT_EV_TENANT_ID = 1,
  CERT_EV_DOMAIN = 2,
  CERT_EV_VERSION = 3,
  CERT_EV_FINGERPRINT = 4,
  CERT_EV_NOT_AFTER_MS = 5,
  CERT_EV_SOURCE_PATH = 6,
  CERT_EV_EXTRA = 7,
  CERT_ONCE_APPLIED = 0,
  CERT_ONCE_RESULT = 1,
  certEventRead = (ev) => {
    const meta = eventMeta(ev),
      source_path = meta[EV_SOURCE_PATH]
    if (source_path && !source_path.startsWith(CERT_SOURCE_PREFIX))
      throw Error('Invalid cert event source_path: ' + source_path)
    const data = eventPayloadParse(ev)
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw Error('Invalid cert event payload')
    noPrivateKeyCheck(data)
    const kind = String(meta[EV_KIND] || data.event_kind || '')
    if (!CERT_EVT_KIND_LI.includes(kind)) throw Error('Unsupported cert event kind: ' + kind)
    const tenant_raw = data.tenant_id,
      tenant_id =
        typeof tenant_raw === 'bigint' ||
        typeof tenant_raw === 'number' ||
        typeof tenant_raw === 'string'
          ? String(tenant_raw).trim()
          : ''
    if (!/^[1-9][0-9]{0,19}$/.test(tenant_id)) throw Error('Invalid cert event tenant_id')
    const domain = cleanDomain(data.domain)
    if (!domain) throw Error('Missing cert event domain')
    const cert_version = Number(data.cert_version)
    if (!Number.isSafeInteger(cert_version) || cert_version < 0)
      throw Error('Invalid cert_version in cert event')
    const fp = String(data.fingerprint_sha256 ?? '').toLowerCase()
    if (kind !== CERT_EVT_FAILED && !/^[0-9a-f]{64}$/.test(fp))
      throw Error('Invalid fingerprint_sha256 in cert event')
    const not_after_ms = Number(data.not_after_ms ?? 0)
    if (!Number.isFinite(not_after_ms) || not_after_ms < 0)
      throw Error('Invalid not_after_ms in cert event')
    const extra = {}
    if (data.err_code != null) extra.err_code = String(data.err_code)
    if (data.err_msg != null) extra.err_msg = String(data.err_msg)
    return [kind, tenant_id, domain, cert_version, fp, not_after_ms, source_path, extra]
  },
  // Executes `fn(cert_version)` only when `cert_version` exceeds the last seen version for `domain`.
  certVersionOnce = async (seen_store, domain, cert_version, fn) => {
    const clean = cleanDomain(domain),
      is_map = seen_store instanceof Map,
      prev = is_map ? seen_store.get(clean) : await seen_store[0](clean)
    if (prev !== undefined && prev !== null && Number(prev) >= cert_version)
      return [false, undefined]
    const result = await fn(cert_version)
    if (is_map) seen_store.set(clean, cert_version)
    else await seen_store[1](clean, cert_version)
    return [true, result]
  }
