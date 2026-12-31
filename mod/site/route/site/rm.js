import { siteRm } from '../../src/service.js'

export default (query, base_schema, uid, env_id, site_id) =>
  siteRm(query, base_schema, uid, env_id, site_id)
