import { sessionExit } from '../../../src/session.js'

export default (query, schema, device_id, env_id, target_uid) =>
  sessionExit(query, schema, device_id, env_id, target_uid)
