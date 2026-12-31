import device from '@anydb.run/mod/device'
import evt from '@anydb.run/mod/evt'
import captcha from '@anydb.run/mod/captcha'
import smtp from '@anydb.run/mod/smtp'
import auth from '@anydb.run/mod/auth'
import file from '@anydb.run/mod/file'
import logo from '@anydb.run/mod/logo'
import site from '@anydb.run/mod/site'
import mail from './mod/mail/index.js'
import sslops from './mod/sslops/index.js'

export const SCHEMA = 'site',
  BASE = [device, evt, captcha, smtp, auth, file, logo, mail],
  SELF = BASE.concat([site, sslops]),
  SITE = [...BASE],
  SITE_OPTION = [sslops]
