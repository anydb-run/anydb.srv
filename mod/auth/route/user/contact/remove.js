import { contactRemove } from '../../../src/service.js'

export default (query, schema, uid, env_id, kind, val) =>
  contactRemove(query, schema, uid, env_id, kind, val)
