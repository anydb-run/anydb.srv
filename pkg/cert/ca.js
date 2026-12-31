// WebCrypto ECDSA P-256 local Root CA generator preserving existing valid CA.
import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { certFresh, keyGen, keyPairWrite } from './x509.js'
import {
  BasicConstraintsExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectKeyIdentifierExtension,
  X509CertificateGenerator
} from '@peculiar/x509'
import {
  CA_ALG,
  CA_CN,
  CA_VALID_MS,
  certDirDefault,
  certPaths,
  pemKeyDecode,
  serialHex
} from './path.js'

export const CA_CRT = 0,
  CA_KEY = 1,
  CA_PEM = 2,
  CA_SIGN_KEY = 3,
  CA_CREATED = 4

const caEnsure = async (cert_dir = certDirDefault(), force = false) => {
  const [ca_crt, ca_key] = certPaths(cert_dir)
  if (!force && existsSync(ca_crt) && existsSync(ca_key)) {
    try {
      const ca_pem = readFileSync(ca_crt, 'utf8'),
        key_pem = readFileSync(ca_key, 'utf8')
      if (certFresh(new X509Certificate(ca_pem))) {
        const sign_key = await globalThis.crypto.subtle.importKey(
          'pkcs8',
          pemKeyDecode(key_pem),
          CA_ALG,
          true,
          ['sign']
        )
        return [ca_crt, ca_key, ca_pem, sign_key, false]
      }
    } catch {}
  }
  const now = Date.now(),
    keys = await keyGen(),
    ca_cert = await X509CertificateGenerator.createSelfSigned({
      serialNumber: serialHex(),
      name: 'CN=' + CA_CN + ', O=AnyDB',
      notBefore: new Date(now - 60000),
      notAfter: new Date(now + CA_VALID_MS),
      keys,
      signingAlgorithm: CA_ALG,
      extensions: [
        new BasicConstraintsExtension(true, undefined, true),
        new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
        await SubjectKeyIdentifierExtension.create(keys.publicKey)
      ]
    }),
    ca_pem = await keyPairWrite(ca_crt, ca_key, ca_cert, keys.privateKey)
  return [ca_crt, ca_key, ca_pem, keys.privateKey, true]
}

export default caEnsure
