import { authSms } from '../../src/service.js'

export default (query, schema, device_id, env_id, account, code) =>
  authSms(query, schema, device_id, env_id, account, code)
