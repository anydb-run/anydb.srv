// WebCrypto ECDSA P-256 leaf SAN certificate generator reusing the trusted local CA.
import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { certFresh, keyGen, keyPairWrite, sanListOf } from './x509.js'
import {
  AuthorityKeyIdentifierExtension,
  BasicConstraintsExtension,
  ExtendedKeyUsage,
  ExtendedKeyUsageExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
  SubjectKeyIdentifierExtension,
  X509Certificate as PeculiarX509,
  X509CertificateGenerator
} from '@peculiar/x509'
import caEnsure, { CA_CRT, CA_KEY, CA_PEM, CA_SIGN_KEY } from './ca.js'
import {
  CA_ALG,
  DEFAULT_DOMAIN_LI,
  LEAF_VALID_MS,
  certDirDefault,
  certPaths,
  serialHex
} from './path.js'

export const LEAF_CREATED = 4,
  domainNorm = (domain_li = DEFAULT_DOMAIN_LI) => {
    const out = new Set()
    for (let i = 0; i < domain_li.length; ++i) {
      const val = String(domain_li[i] ?? '')
        .trim()
        .toLowerCase()
      if (val) out.add(val)
    }
    if (!out.size) out.add('localhost')
    out.add('127.0.0.1')
    out.add('::1')
    return [...out]
  }

const leafCovers = (leaf_pem, ca_pem, domain_li) => {
    try {
      const leaf = new X509Certificate(leaf_pem),
        ca = new X509Certificate(ca_pem)
      if (!leaf.verify(ca.publicKey) || !certFresh(leaf)) return false
      const san_set = new Set(sanListOf(leaf).map((s) => s.toLowerCase()))
      for (let i = 0; i < domain_li.length; ++i) {
        const d = domain_li[i]
        if (isIP(d)) {
          if (!leaf.checkIP(d)) return false
        } else if (d.startsWith('*.')) {
          if (!san_set.has('dns:' + d)) return false
        } else if (!leaf.checkHost(d)) {
          return false
        }
      }
      return true
    } catch {
      return false
    }
  },
  leafEnsure = async (
    cert_dir = certDirDefault(),
    domain_li = DEFAULT_DOMAIN_LI,
    force = false,
    ca_tuple = null
  ) => {
    const ca = ca_tuple ?? (await caEnsure(cert_dir, false)),
      ca_crt = ca[CA_CRT],
      ca_key = ca[CA_KEY],
      ca_pem = ca[CA_PEM],
      ca_sign_key = ca[CA_SIGN_KEY],
      [, , leaf_crt, leaf_key] = certPaths(cert_dir),
      norm_li = domainNorm(domain_li)
    if (!force && existsSync(leaf_crt) && existsSync(leaf_key)) {
      const leaf_pem = readFileSync(leaf_crt, 'utf8')
      if (leafCovers(leaf_pem, ca_pem, norm_li)) return [ca_crt, ca_key, leaf_crt, leaf_key, false]
    }
    const now = Date.now(),
      leaf_keys = await keyGen(),
      ca_x509 = new PeculiarX509(ca_pem),
      ca_pub_key = await ca_x509.publicKey.export(),
      san_li = norm_li.map((value) => ({ type: isIP(value) ? 'ip' : 'dns', value })),
      cn = norm_li.find((d) => !isIP(d)) ?? 'localhost',
      leaf_cert = await X509CertificateGenerator.create({
        serialNumber: serialHex(),
        subject: 'CN=' + cn,
        issuer: ca_x509.subject,
        notBefore: new Date(now - 60000),
        notAfter: new Date(now + LEAF_VALID_MS),
        publicKey: leaf_keys.publicKey,
        signingKey: ca_sign_key,
        signingAlgorithm: CA_ALG,
        extensions: [
          new BasicConstraintsExtension(false, undefined, true),
          new KeyUsagesExtension(
            KeyUsageFlags.digitalSignature | KeyUsageFlags.keyEncipherment,
            true
          ),
          new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
          new SubjectAlternativeNameExtension(san_li),
          await SubjectKeyIdentifierExtension.create(leaf_keys.publicKey),
          await AuthorityKeyIdentifierExtension.create(ca_pub_key)
        ]
      })
    await keyPairWrite(leaf_crt, leaf_key, leaf_cert, leaf_keys.privateKey)
    return [ca_crt, ca_key, leaf_crt, leaf_key, true]
  }

export default leafEnsure
