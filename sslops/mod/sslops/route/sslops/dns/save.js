import { dnsAccountSave } from '../../../src/dns.js'

export default (env, query, schema, uid, env_id, provider, label, cred) =>
  dnsAccountSave(query, schema, env, uid, env_id, provider, label, cred)
