import { siteSmtpTplRm } from '../../../../src/service.js'

export default (query, base_schema, uid, env_id, site_id, tpl_key, lang) =>
  siteSmtpTplRm(query, base_schema, uid, env_id, site_id, tpl_key, lang)
