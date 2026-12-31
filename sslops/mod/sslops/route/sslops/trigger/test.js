import { evtRecord } from '@anydb.run/mod/evt/src/log.js'
import { schemaTable } from '@anydb.run/pg/schema'
import { CERT_EVT_RENEWED } from '@anydb.run/trigger/cert'
import { domainClean } from '@anydb.run/x509/domain'
import { certEventBuild, certEventDispatch } from '../../../src/cert.js'
import { uidAssert } from '../../../src/tpl.js'

export default async (
  env,
  query,
  schema,
  uid,
  env_id,
  domain,
  event_kind,
  cert_version,
  fingerprint_sha256,
  not_after_ms
) => {
  uidAssert(uid)
  const clean_domain = domainClean(domain)
  if (!clean_domain || !clean_domain.includes('.')) throw Error('Invalid domain name')
  const [cert_hit] = await query(
    'SELECT 1 FROM ' +
      schemaTable(schema, 'ssl_cert') +
      ' WHERE uid = $1::u64 AND domain = $2 LIMIT 1',
    [uid, clean_domain]
  )
  if (!cert_hit) throw Error('Certificate record not found')
  const tenant_id = String(env?.ANYDB_TENANT_ID || uid),
    kind = String(event_kind || CERT_EVT_RENEWED),
    ev = certEventBuild(
      kind,
      tenant_id,
      clean_domain,
      Number(cert_version || 1),
      String(fingerprint_sha256 || '0'.repeat(64)),
      Number(not_after_ms || Date.now() + 86_400_000)
    ),
    dispatched = await certEventDispatch(env, ev)
  await evtRecord(query, schema, 'sslops.trigger.test', uid, env_id, {
    domain: ev.payload.domain,
    event_kind: kind,
    dispatched
  })
  return { ok: true, dispatched, event: ev }
}
