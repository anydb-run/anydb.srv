import { certRenewExec } from '../../../src/cert.js'

export default (env, query, schema, uid, env_id, id) =>
  certRenewExec(query, schema, env, uid, env_id, id)
