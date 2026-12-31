import { authLogin } from '../../src/service.js'

export default (query, schema, device_id, env_id, channel, account, password) =>
  authLogin(query, schema, device_id, env_id, channel, account, password)
