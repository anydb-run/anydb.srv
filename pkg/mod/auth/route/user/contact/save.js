import { contactSave } from '../../../src/service.js'

export default (query, schema, uid, env_id, kind, previous, next, code) =>
  contactSave(query, schema, uid, env_id, kind, previous, next, code)
