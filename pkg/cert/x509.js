// Shared WebCrypto X.509 bootstrap, freshness check, SAN list parser, and PEM writer.
import 'reflect-metadata'
import { cryptoProvider } from '@peculiar/x509'
import { CA_ALG, MIN_VALID_MS, pemKeyEncode, pemWrite } from './path.js'

cryptoProvider.set(globalThis.crypto)

export const keyGen = () => globalThis.crypto.subtle.generateKey(CA_ALG, true, ['sign', 'verify']),
  certFresh = (x509) => Date.parse(x509.validTo) - Date.now() > MIN_VALID_MS,
  sanListOf = (x509) =>
    (x509.subjectAltName ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  keyPairWrite = async (crt_path, key_path, cert_obj, priv_key) => {
    const cert_pem = cert_obj.toString('pem') + '\n',
      key_pem = pemKeyEncode(await globalThis.crypto.subtle.exportKey('pkcs8', priv_key))
    await pemWrite(crt_path, cert_pem, 0o644)
    await pemWrite(key_path, key_pem, 0o600)
    return cert_pem
  }
