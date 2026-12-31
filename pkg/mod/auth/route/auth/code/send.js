import { codeSend } from '../../../src/service.js'

export default (req, env, query, schema, uid_or_0, device_id, captcha, kind, target, purpose) => {
  const host =
      (req.headers.get('host') || new URL(req.url).hostname).split(':')[0] || 'anydb.local',
    accept_lang = req.headers.get('accept-language') || ''
  return codeSend(
    query,
    schema,
    kind,
    target,
    purpose,
    host,
    accept_lang,
    env?.MAIL_TPL,
    Boolean(uid_or_0)
  )
}
