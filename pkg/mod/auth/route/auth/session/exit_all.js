import { sessionExitAll } from '../../../src/session.js'

export default (query, schema, device_id, env_id) =>
  sessionExitAll(query, schema, device_id, env_id)
