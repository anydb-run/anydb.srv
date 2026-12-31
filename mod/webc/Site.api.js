// Backend-agnostic WebC Site management API adapter.
import rpcCall from './rpc.js'

const siteApi = (captcha_open, origin = '') => {
  const call = (path, arg_li = []) => rpcCall(path, arg_li, captcha_open, origin)
  return [
    () => call('/site/list'),
    (name, host_li, mod_name_li, smtp_li = []) =>
      call('/site/create', [name, host_li, mod_name_li, smtp_li]),
    (site_id, name, status) => call('/site/update', [site_id, name, status]),
    (site_id, mod_name, enabled) => call('/site/mod', [site_id, mod_name, enabled]),
    (site_id, host) => call('/site/host/add', [site_id, host]),
    (site_id, host) => call('/site/host/rm', [site_id, host]),
    (site_id) => call('/site/rm', [site_id])
  ]
}

export const siteSmtpApi = (captcha_open, origin = '') => {
  const call = (path, arg_li = []) => rpcCall(path, arg_li, captcha_open, origin)
  return [
    (site_id) => call('/site/smtp/list', [site_id]),
    (site_id, host, port, tls, account, pass, sender, sender_name, priority, enabled) =>
      call('/site/smtp/add', [
        site_id,
        host,
        port,
        tls,
        account,
        pass,
        sender,
        sender_name,
        priority,
        enabled
      ]),
    (site_id, id, host, port, tls, account, pass, sender, sender_name, priority, enabled) =>
      call('/site/smtp/update', [
        site_id,
        id,
        host,
        port,
        tls,
        account,
        pass,
        sender,
        sender_name,
        priority,
        enabled
      ]),
    (site_id, id) => call('/site/smtp/rm', [site_id, id]),
    (site_id, to) => call('/site/smtp/test', [site_id, to]),
    (site_id) => call('/site/smtp/tpl/list', [site_id]),
    (site_id, tpl_key, lang, subject, body) =>
      call('/site/smtp/tpl/set', [site_id, tpl_key, lang, subject, body]),
    (site_id, tpl_key, lang) => call('/site/smtp/tpl/rm', [site_id, tpl_key, lang])
  ]
}

export default siteApi
