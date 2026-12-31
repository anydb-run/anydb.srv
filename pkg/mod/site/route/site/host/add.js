import { siteHostAdd } from '../../../src/service.js'

export default (query, base_schema, uid, env_id, site_id, host) =>
  siteHostAdd(query, base_schema, uid, env_id, site_id, host)
