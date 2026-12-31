// Thin CLI command delegating local CA/SAN generation and trust management to @anydb.run/cert.
import certInstall, {
  STATUS_CA_CRT,
  STATUS_HAS_CA,
  STATUS_HAS_LEAF,
  STATUS_LEAF_CRT,
  STATUS_SAN_LI,
  STATUS_TRUSTED,
  STATUS_VALID_TO,
  certEnsure,
  certStatus,
  certUninstall
} from '@anydb.run/cert'
import caEnsure from '@anydb.run/cert/ca'
import { certDirDefault } from '@anydb.run/cert/path'
import { trustInstall } from '@anydb.run/cert/trust'

export const certInit = async (cert_dir = certDirDefault(), domain_li, force = false) => {
  const [ca_crt, ca_key, leaf_crt, leaf_key] = await certEnsure(cert_dir, domain_li, force)
  return [ca_crt, ca_key, leaf_crt, leaf_key]
}

export default async (action, cert_dir = certDirDefault(), domain_li = [], force = false) => {
  const domains = domain_li.length ? domain_li : undefined
  if (action === 'install') {
    const [ca_crt, ca_key, leaf_crt, leaf_key, changed, nss_count] = await certInstall(
      cert_dir,
      domains,
      force
    )
    return [
      'CA: ' + ca_crt,
      'CA Key: ' + ca_key,
      'Leaf: ' + leaf_crt,
      'Leaf Key: ' + leaf_key,
      'Trusted: ' +
        (changed ? 'installed' : 'already trusted') +
        (nss_count ? ' (+ ' + nss_count + ' NSS db)' : ''),
      'Node hint: NODE_EXTRA_CA_CERTS=' + ca_crt
    ]
  }
  if (action === 'init') return certInit(cert_dir, domains, force)
  if (action === 'trust') {
    const [ca_crt] = await caEnsure(cert_dir, false),
      [, nss_count, hint] = await trustInstall(ca_crt),
      out = ['trusted CA from ' + ca_crt + (nss_count ? ' (+ ' + nss_count + ' NSS db)' : '')]
    if (hint) out.push('note: ' + hint)
    return out
  }
  if (action === 'untrust' || action === 'uninstall') {
    const [, nss_count] = await certUninstall()
    return 'untrusted AnyDB Local Dev CA' + (nss_count ? ' (- ' + nss_count + ' NSS db)' : '')
  }
  if (action === 'status') {
    const st = await certStatus(cert_dir),
      out = [
        'CA: ' + (st[STATUS_HAS_CA] ? st[STATUS_CA_CRT] : 'missing'),
        'Trusted: ' + (st[STATUS_TRUSTED] ? 'yes' : 'no'),
        'Leaf: ' + (st[STATUS_HAS_LEAF] ? st[STATUS_LEAF_CRT] : 'missing')
      ]
    if (st[STATUS_VALID_TO]) out.push('Valid until: ' + st[STATUS_VALID_TO])
    if (st[STATUS_SAN_LI].length) out.push('SANs: ' + st[STATUS_SAN_LI].join(', '))
    return out
  }
  throw Error('Usage: anydb-srv cert <install|init|trust|untrust|uninstall|status>')
}
