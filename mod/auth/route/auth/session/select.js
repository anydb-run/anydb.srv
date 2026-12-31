import { sessionSelect } from '../../../src/session.js'

export default (query, schema, device_id, env_id, target_uid) =>
  sessionSelect(query, schema, device_id, env_id, target_uid)
