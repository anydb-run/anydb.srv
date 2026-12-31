import { siteCreate } from '../../src/service.js'

export default (query, base_schema, uid, env_id, env, name, host_li, mod_name_li, smtp_li) =>
  siteCreate(query, base_schema, uid, env_id, name, host_li, mod_name_li, env.MOD_MAP, smtp_li)
