import { siteSmtpTplSet } from '../../../../src/service.js'

export default (query, base_schema, uid, env_id, site_id, tpl_key, lang, subject, body) =>
  siteSmtpTplSet(query, base_schema, uid, env_id, site_id, tpl_key, lang, subject, body)
