// High-level local HTTPS certificate provisioning, OS trust installation, and status API.
import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import log from '@3-/log'
import caEnsure, { CA_CREATED } from './ca.js'
import leafEnsure from './leaf.js'
import { DEFAULT_DOMAIN_LI, certDirDefault, certPaths } from './path.js'
import { trustCheck, trustInstall, trustUninstall } from './trust.js'
import { sanListOf } from './x509.js'

export const STATUS_HAS_CA = 0,
  STATUS_TRUSTED = 1,
  STATUS_HAS_LEAF = 2,
  STATUS_VALID_TO = 3,
  STATUS_SAN_LI = 4,
  STATUS_CA_CRT = 5,
  STATUS_LEAF_CRT = 6,
  certEnsure = async (
    cert_dir = certDirDefault(),
    domain_li = DEFAULT_DOMAIN_LI,
    force = false
  ) => {
    const ca_tuple = await caEnsure(cert_dir, force),
      ca_created = ca_tuple[CA_CREATED],
      [ca_crt, ca_key, leaf_crt, leaf_key, leaf_created] = await leafEnsure(
        cert_dir,
        domain_li,
        force || ca_created,
        ca_tuple
      )
    return [ca_crt, ca_key, leaf_crt, leaf_key, ca_created, leaf_created]
  },
  certUninstall = () => trustUninstall(),
  certStatus = async (cert_dir = certDirDefault()) => {
    const [ca_crt, , leaf_crt] = certPaths(cert_dir),
      has_ca = existsSync(ca_crt),
      trusted = has_ca ? await trustCheck(ca_crt) : false,
      has_leaf = existsSync(leaf_crt)
    let valid_to = '',
      san_li = []
    if (has_leaf) {
      const x509 = new X509Certificate(readFileSync(leaf_crt, 'utf8'))
      valid_to = x509.validTo
      san_li = sanListOf(x509)
    }
    return [has_ca, trusted, has_leaf, valid_to, san_li, ca_crt, leaf_crt]
  }

export default async (
  cert_dir = certDirDefault(),
  domain_li = DEFAULT_DOMAIN_LI,
  force = false
) => {
  const [ca_crt, ca_key, leaf_crt, leaf_key, ca_created] = await certEnsure(
      cert_dir,
      domain_li,
      force
    ),
    already = !ca_created && !force && (await trustCheck(ca_crt))
  let nss_count = 0
  if (!already) {
    const [, count, hint] = await trustInstall(ca_crt)
    nss_count = count
    log('trusted local CA: ' + ca_crt + (count ? ' (+ ' + count + ' NSS db)' : ''))
    if (hint) log('note: ' + hint)
  } else {
    log('local CA already trusted: ' + ca_crt)
  }
  return [ca_crt, ca_key, leaf_crt, leaf_key, !already, nss_count]
}
