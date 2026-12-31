// Verification code delivery delegating email to per-site mod/smtp with optional test hook.
import { smtpSend } from '../../smtp/src/service.js'
import { BIND, EMAIL, RESET, SIGNUP } from './const.js'

let sender = null

const tplKeyOf = (purpose, is_logged_in) => {
  if (purpose === RESET) return 'auth.reset'
  if (purpose === BIND || (purpose === SIGNUP && is_logged_in)) return 'auth.bind'
  return 'auth.signup'
}

export const mailSendSet = (fn) => {
    sender = fn || null
  },
  mailSend = async (
    query,
    schema,
    kind,
    target,
    purpose,
    code,
    host = '',
    accept_lang = '',
    mail_tpl_map = null,
    is_logged_in = false
  ) => {
    if (sender) return sender(kind, target, purpose, code)
    if (kind === EMAIL) {
      return smtpSend(
        query,
        schema,
        target,
        tplKeyOf(purpose, is_logged_in),
        [host || 'anydb.local', code],
        accept_lang,
        mail_tpl_map
      )
    }
    console.log('[auth-sms]', purpose, target, code)
  }
