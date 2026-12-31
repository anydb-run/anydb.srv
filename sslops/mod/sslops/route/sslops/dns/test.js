import { dnsAccountCheck } from '../../../src/dns.js'

export default (env, query, schema, uid, env_id, id, domain) =>
  dnsAccountCheck(query, schema, env, uid, env_id, id, domain)
