import { siteSmtpTest } from '../../../src/service.js'

export default (req, query, base_schema, uid, site_id, to) =>
  siteSmtpTest(query, base_schema, uid, site_id, to, req.headers.get('accept-language') || '')
