import { workerTplDeploy } from '../../../src/tpl.js'

export default (env, query, schema, uid, env_id, spec) =>
  workerTplDeploy(query, schema, env, uid, env_id, spec)
