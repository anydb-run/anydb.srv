import { siteModSet } from '../../src/service.js'

export default (query, base_schema, uid, env_id, env, site_id, mod_name, enabled) =>
  siteModSet(query, base_schema, uid, env_id, site_id, mod_name, enabled, env.MOD_MAP)
