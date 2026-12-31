// Pure WebCrypto ACME JWS (ES256/RS256) signer, account key helpers, and RFC 7638 thumbprints.
import {
  b64uEncode,
  b64uJson,
  derToPem,
  pemToDer,
  sha256B64u,
  utf8
} from '@anydb.run/x509/encoding'

const EC_ALG = { name: 'ECDSA', namedCurve: 'P-256' },
  RSA_ALG = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
  publicJwkOf = (jwk) =>
    jwk.kty === 'EC'
      ? { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }
      : { e: jwk.e, kty: jwk.kty, n: jwk.n },
  thumbOfJwk = (jwk) => sha256B64u(JSON.stringify(publicJwkOf(jwk))),
  signAlgOf = (crypto_key) =>
    crypto_key.algorithm?.name === 'ECDSA'
      ? ['ES256', { name: 'ECDSA', hash: 'SHA-256' }]
      : ['RS256', 'RSASSA-PKCS1-v1_5']

export const ACCT_KEY = 0,
  ACCT_THUMB = 1,
  ACCT_PEM = 2,
  accountKeyGenerate = async () => {
    const pair = await crypto.subtle.generateKey(EC_ALG, true, ['sign', 'verify']),
      pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey)),
      jwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
    return [pair.privateKey, await thumbOfJwk(jwk), derToPem(pkcs8, 'PRIVATE KEY')]
  },
  accountKeyImport = async (pem) => {
    const der = pemToDer(pem)
    let key
    try {
      key = await crypto.subtle.importKey('pkcs8', der, EC_ALG, true, ['sign'])
    } catch {
      key = await crypto.subtle.importKey('pkcs8', der, RSA_ALG, true, ['sign'])
    }
    const jwk = await crypto.subtle.exportKey('jwk', key)
    return [key, await thumbOfJwk(jwk)]
  },
  dns01Val = (token, thumb) => sha256B64u(token + '.' + thumb),
  jwsSign = async (crypto_key, kid, url, nonce, payload) => {
    const [alg, sign_alg] = signAlgOf(crypto_key),
      prot = kid
        ? { alg, kid, nonce, url }
        : { alg, jwk: publicJwkOf(await crypto.subtle.exportKey('jwk', crypto_key)), nonce, url },
      prot_b64 = b64uJson(prot),
      pay_b64 = payload === null ? '' : b64uJson(payload),
      sig = new Uint8Array(
        await crypto.subtle.sign(sign_alg, crypto_key, utf8(prot_b64 + '.' + pay_b64))
      )
    return JSON.stringify({
      protected: prot_b64,
      payload: pay_b64,
      signature: b64uEncode(sig)
    })
  }
