// Sequential multi-account failover SMTP sender built on @anydb.run/connect.

import { ERR_SMTP_EMPTY, ERR_SMTP_REJECT } from './const.js'
import { smtpErr, smtpSessionSend } from './proto.js'

export const smtpSendOne = (account, msg, opt_li = []) => smtpSessionSend(account, msg, opt_li)

export default async (account_li, msg, opt_li = []) => {
  if (!account_li?.length) throw smtpErr(ERR_SMTP_EMPTY, 'No SMTP accounts configured')
  const err_li = []
  for (let i = 0; i < account_li.length; ++i) {
    try {
      await smtpSendOne(account_li[i], msg, opt_li)
      return [i]
    } catch (err) {
      err_li.push([i, err])
    }
  }
  const last = err_li[err_li.length - 1][1],
    agg = smtpErr(
      ERR_SMTP_REJECT,
      'All ' + err_li.length + ' SMTP account(s) failed: ' + (last?.message ?? String(last)),
      last?.reply_code ?? 0
    )
  agg.error_li = err_li
  throw agg
}
