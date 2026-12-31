import { siteSmtpTplList } from '../../../../src/service.js'

export default (env, query, base_schema, uid, site_id) =>
  siteSmtpTplList(query, base_schema, uid, site_id, env.MAIL_TPL)
