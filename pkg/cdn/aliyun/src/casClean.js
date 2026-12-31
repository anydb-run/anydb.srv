// Aliyun CAS expired certificate cleaner preserving bound and CertInUse entries.
import { domainClean } from '@anydb.run/x509/domain'
import { CAS_HOST, CAS_VER } from './api.js'
import list, { casOwned } from './casList.js'

export default async (call, domains) => {
  const clean_li = [...new Set([...domains].map(domainClean))].filter(Boolean)
  if (!clean_li.length) return [0, 0]
  let deleted = 0,
    kept = 0,
    fatal
  for await (const page of list(call)) {
    for (const row of page) {
      if (!casOwned(clean_li, row)) continue
      try {
        await call(
          CAS_HOST,
          'DeleteUserCertificate',
          CAS_VER,
          [['CertId', String(row.CertificateId)]],
          'FORM'
        )
        ++deleted
      } catch (err) {
        ++kept
        if (err?.code !== 'CertInUse') fatal ??= err
      }
    }
  }
  if (fatal) throw fatal
  return [deleted, kept]
}
