import { contactPromote } from '../../../src/service.js'

export default (query, schema, uid, env_id, kind, val) =>
  contactPromote(query, schema, uid, env_id, kind, val)
