import { certUpsert } from '../../../src/cert.js'

export default (query, schema, uid, env_id, dns_id, domain, mode) =>
  certUpsert(query, schema, uid, env_id, dns_id, domain, mode)
