// WebCrypto AES-256-GCM envelope encryption and secret masking helpers (Web Standard only).
import { b64uDecode, b64uEncode, sha256Bytes, textDecode, utf8 } from '@anydb.run/x509/encoding'

const ENC_PREFIX = 'enc:v1:',
  aesKeyDerive = async (master_secret) => {
    const secret = String(master_secret ?? '').trim()
    if (!secret) throw Error('Missing SSLOPS_MASTER_KEY or ANYDB_MASTER_KEY')
    const raw = await sha256Bytes(utf8(secret))
    return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
  },
  textDecrypt = async (master_secret, payload) => {
    const raw = String(payload ?? '')
    if (!raw.startsWith(ENC_PREFIX)) throw Error('Invalid encrypted secret payload')
    const rest = raw.slice(ENC_PREFIX.length),
      sep = rest.indexOf(':')
    if (sep <= 0) throw Error('Malformed encrypted secret payload')
    const iv = b64uDecode(rest.slice(0, sep)),
      ct = b64uDecode(rest.slice(sep + 1)),
      key = await aesKeyDerive(master_secret),
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct)
    return textDecode(new Uint8Array(plain))
  }

export const masterKeyGet = (env) => {
    const key =
      String(env?.SSLOPS_MASTER_KEY ?? '').trim() || String(env?.ANYDB_MASTER_KEY ?? '').trim()
    if (!key) throw Error('Missing SSLOPS_MASTER_KEY or ANYDB_MASTER_KEY')
    return key
  },
  secretMask = (raw) => {
    const text = String(raw ?? '').trim()
    if (!text) return ''
    if (text.length <= 6) return '***'
    return text.slice(0, 2) + '***' + text.slice(-2)
  },
  textEncrypt = async (master_secret, plain_text) => {
    const key = await aesKeyDerive(master_secret),
      iv = crypto.getRandomValues(new Uint8Array(12)),
      ct = new Uint8Array(
        await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, utf8(String(plain_text ?? '')))
      )
    return ENC_PREFIX + b64uEncode(iv) + ':' + b64uEncode(ct)
  },
  credEncrypt = (master_secret, cred_obj) => textEncrypt(master_secret, JSON.stringify(cred_obj)),
  credDecrypt = async (master_secret, payload) =>
    JSON.parse(await textDecrypt(master_secret, payload))
