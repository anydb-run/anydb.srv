import { filePresign, s3CfgFromEnv } from '../../src/service.js'

export default (query, schema, env, uid, env_id, hash_b64, size, mime) =>
  filePresign(query, schema, s3CfgFromEnv(env), uid, env_id, hash_b64, size, mime)
