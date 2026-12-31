import { fileConfirm, s3CfgFromEnv } from '../../src/service.js'

export default (query, schema, env, uid, env_id, hash_b64) =>
  fileConfirm(query, schema, s3CfgFromEnv(env), uid, env_id, hash_b64)
