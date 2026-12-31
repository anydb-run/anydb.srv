import { siteUpdate } from '../../src/service.js'

export default (query, base_schema, uid, env_id, site_id, name, status) =>
  siteUpdate(query, base_schema, uid, env_id, site_id, name, status)
