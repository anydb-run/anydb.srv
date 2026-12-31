import { authSignup } from '../../src/service.js'

export default (
  query,
  schema,
  device_id,
  env_id,
  captcha,
  channel,
  account,
  name,
  password,
  code
) => authSignup(query, schema, device_id, env_id, channel, account, name, password, code)
