import { userPasswordSet } from '../../src/service.js'

export default (query, schema, uid, env_id, current_pwd, next_pwd) =>
  userPasswordSet(query, schema, uid, env_id, current_pwd, next_pwd)
