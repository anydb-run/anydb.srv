import { siteSmtpRm } from '../../../src/service.js'

export default (query, base_schema, uid, env_id, site_id, id) =>
  siteSmtpRm(query, base_schema, uid, env_id, site_id, id)
