import { authReset } from '../../src/service.js'

export default (query, schema, device_id, env_id, captcha, channel, account, password, code) =>
  authReset(query, schema, env_id, channel, account, password, code)
