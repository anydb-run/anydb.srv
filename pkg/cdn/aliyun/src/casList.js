// Aliyun CAS bound-certificate filter and expired certificate lister.
import pages from '@anydb.run/cloud-sign/page'
import { domainClean, domainMatch } from '@anydb.run/x509/domain'
import { CAS_HOST, CAS_VER } from './api.js'
import httpsPages from './cdnHttps.js'

const SIZE = 50,
  NAME_RE = /^ops-.+-\d{13}$/,
  inventory = (call, action, field, total, params = []) =>
    pages(
      async (page, size) => {
        const data = await call(
          CAS_HOST,
          action,
          CAS_VER,
          [...params, ['CurrentPage', page], ['ShowSize', size]],
          'FORM'
        )
        if (
          (data.CurrentPage != null && Number(data.CurrentPage) !== page) ||
          (data.ShowSize != null && Number(data.ShowSize) !== size)
        )
          throw Error('Unexpected CAS pagination')
        return [data[field] ?? [], data[total]]
      },
      SIZE,
      action === 'ListUserCertificateOrder'
    ),
  bindings = async (call) => {
    const ids = new Set(),
      names = new Set()
    for await (const rows of inventory(call, 'ListCloudResources', 'Data', 'Total'))
      for (const { CertId, CertName } of rows) {
        if (CertId != null) ids.add(String(CertId))
        if (CertName) names.add(CertName)
      }
    for await (const rows of httpsPages(call)) {
      for (const [, , name] of rows) {
        if (name) names.add(name)
      }
    }
    return [ids, names]
  }

export const casOwned = (domain_li, row) => {
  const { Name, CommonName, Sans } = row
  if (
    typeof Name !== 'string' ||
    !NAME_RE.test(Name) ||
    typeof CommonName !== 'string' ||
    !CommonName ||
    typeof Sans !== 'string' ||
    !Sans
  )
    return null
  const host = domainClean(Name.slice(4, -14)),
    raw_names = [CommonName, ...Sans.split(',')]
  if (!host) return null
  const names = []
  for (const raw_name of raw_names) {
    const name = domainClean(raw_name)
    if (!name) return null
    names.push(name)
  }
  for (const domain of domain_li) {
    const wildcard = '*.' + domain
    if (
      domainMatch(domain, host) &&
      names.includes(domain) &&
      names.includes(wildcard) &&
      names.every((name) => name === domain || name === wildcard)
    )
      return domain
  }
  return null
}

export default async function* list(call) {
  let ids, names
  for await (const rows of inventory(
    call,
    'ListUserCertificateOrder',
    'CertificateOrderList',
    'TotalCount',
    [
      ['OrderType', 'UPLOAD'],
      ['Status', 'EXPIRED']
    ]
  )) {
    if (!ids) [ids, names] = await bindings(call)
    yield rows.filter(
      ({ CertificateId: id, Name, Upload, Expired }) =>
        Number.isSafeInteger(id) &&
        id > 0 &&
        Upload === true &&
        Expired === true &&
        !ids.has(String(id)) &&
        !names.has(Name)
    )
  }
}
