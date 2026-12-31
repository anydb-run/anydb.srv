// Backend-agnostic WebC Auth API adapter paired with Captcha.api replay.
import rpcCall from './rpc.js'

const PHONE = 5,
  authApi = (captcha_open, origin = '') => {
    const call = (path, arg_li = []) => rpcCall(path, arg_li, captcha_open, origin),
      list = () => call('/auth/session/list'),
      select = (uid) => call('/auth/session/select', [uid]),
      exit = (uid) => call('/auth/session/exit', [uid]),
      exitAll = () => call('/auth/session/exit_all'),
      forget = (uid) => call('/auth/session/forget', [uid]),
      send = (kind, purpose, target) => call('/auth/code/send', [kind, target, purpose]),
      login = (channel, account, pwd) => call('/auth/login', [channel, account, pwd]),
      signup = (channel, account, name, pwd, code) =>
        call('/auth/signup', [channel, account, name, pwd, code]),
      reset = (channel, account, pwd, code) => call('/auth/reset', [channel, account, pwd, code]),
      sms = (account, code) => call('/auth/sms', [account, code]),
      methods = (channel) => [
        login.bind(null, channel),
        (purpose, target) => send(channel, purpose, target),
        reset.bind(null, channel),
        signup.bind(null, channel),
        channel === PHONE && sms
      ]
    return [[list, select, exit, exitAll, forget], methods, send]
  }

export default authApi
