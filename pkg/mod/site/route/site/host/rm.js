import { siteHostRm } from '../../../src/service.js'

export default (query, base_schema, uid, env_id, site_id, host) =>
  siteHostRm(query, base_schema, uid, env_id, site_id, host)
