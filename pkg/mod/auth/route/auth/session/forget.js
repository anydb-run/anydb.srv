import { sessionForget } from '../../../src/session.js'

export default (query, schema, device_id, target_uid) =>
  sessionForget(query, schema, device_id, target_uid)
