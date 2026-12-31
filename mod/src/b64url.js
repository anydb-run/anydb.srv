// Zero-dependency base64url helpers for 32-byte tokens and SHA-256 hashes.

const ENC_OPT = { alphabet: 'base64url', omitPadding: true },
  DEC_OPT = { alphabet: 'base64url' },
  B64_32_RE = /^[A-Za-z0-9_-]{43}$/

export const b64UrlEnc = (bytes) => bytes.toBase64(ENC_OPT),
  b64Url32Dec = (text) =>
    typeof text === 'string' && B64_32_RE.test(text) ? Uint8Array.fromBase64(text, DEC_OPT) : null
