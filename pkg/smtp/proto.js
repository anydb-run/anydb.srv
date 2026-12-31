// Low-level SMTP protocol session runner over @anydb.run/connect.

import { SOCK_START_TLS } from '@anydb.run/connect'
import starttls from '@anydb.run/connect/starttls'
import tcp from '@anydb.run/connect/tcp'
import tls from '@anydb.run/connect/tls'
import {
  ERR_SMTP_AUTH,
  ERR_SMTP_CONN,
  ERR_SMTP_PROTO,
  ERR_SMTP_REJECT,
  MSG_HTML,
  MSG_SUBJECT,
  MSG_TEXT,
  MSG_TO,
  SMTP_ACCOUNT,
  SMTP_HOST,
  SMTP_PASS,
  SMTP_PORT,
  SMTP_SENDER,
  SMTP_SENDER_NAME,
  SMTP_TLS,
  TLS_OFF,
  TLS_ON,
  TLS_STARTTLS
} from './const.js'
import { addrSanitize, b64Encode, dotStuff, headerStrip, mimeBuild } from './mime.js'

const ENC = new TextEncoder(),
  DEC = new TextDecoder(),
  REPLY_LINE_RE = /^(\d{3})([ -])(.*)$/,
  SMTP_DEF = [15000, '', false, undefined, null],
  tlsModeNormalize = (raw) => {
    if (raw === true || raw === TLS_ON) return TLS_ON
    if (raw === TLS_STARTTLS) return TLS_STARTTLS
    return TLS_OFF
  }

export const smtpErr = (code, message, reply_code = 0) => {
  const err = Error(message)
  err.code = code
  err.reply_code = reply_code
  return err
}

const passToString = (raw) => (raw instanceof Uint8Array ? DEC.decode(raw) : raw || ''),
  lineReaderCreate = (read_fn) => {
    let buf = new Uint8Array(0)
    const reset = () => {
        buf = new Uint8Array(0)
      },
      lineRead = async () => {
        for (;;) {
          const lf = buf.indexOf(0x0a)
          if (lf !== -1) {
            const end = lf > 0 && buf[lf - 1] === 0x0d ? lf - 1 : lf,
              line = DEC.decode(buf.subarray(0, end))
            buf = buf.subarray(lf + 1)
            return line
          }
          const chunk = await read_fn()
          if (!chunk || chunk.length === 0) throw smtpErr(ERR_SMTP_CONN, 'SMTP connection closed')
          const merged = new Uint8Array(buf.length + chunk.length)
          merged.set(buf, 0)
          merged.set(chunk, buf.length)
          buf = merged
        }
      },
      replyRead = async () => {
        const line_li = []
        let status = 0
        for (;;) {
          const line = await lineRead(),
            m = REPLY_LINE_RE.exec(line)
          if (!m) throw smtpErr(ERR_SMTP_PROTO, 'Invalid SMTP reply: ' + line)
          status = Number(m[1])
          line_li.push(m[3])
          if (m[2] === ' ') return [status, line_li]
        }
      }
    return [replyRead, reset]
  },
  replyExpect = (reply, ok_li, label) => {
    const [status, line_li] = reply
    if (ok_li.includes(status)) return reply
    const detail = line_li.join(' ')
    throw smtpErr(
      status >= 500 && label === 'AUTH' ? ERR_SMTP_AUTH : ERR_SMTP_REJECT,
      label + ' failed (' + status + '): ' + detail,
      status
    )
  },
  ehloParse = (line_li) => {
    const cap_set = new Set(),
      auth_set = new Set()
    for (let i = 0; i < line_li.length; ++i) {
      const upper = line_li[i].trim().toUpperCase()
      if (!upper) continue
      const sp = upper.indexOf(' '),
        key = sp === -1 ? upper : upper.slice(0, sp)
      cap_set.add(key)
      if (key === 'AUTH' && sp !== -1) {
        for (const mech of upper.slice(sp + 1).split(/\s+/)) {
          if (mech) auth_set.add(mech)
        }
      }
    }
    return [cap_set, auth_set]
  },
  sockOpen = async (host, port, timeout_ms, tls_mode, tls_opt, connect_fn) => {
    try {
      if (connect_fn) return await connect_fn(host, port, timeout_ms, tls_mode, tls_opt)
      if (tls_mode === TLS_ON) return await tls(host, port, timeout_ms, tls_opt)
      if (tls_mode === TLS_STARTTLS) return await starttls(host, port, timeout_ms, tls_opt)
      return await tcp(host, port, timeout_ms)
    } catch (err) {
      throw smtpErr(ERR_SMTP_CONN, err?.message ?? String(err))
    }
  }

export const smtpSessionSend = async (account, msg, opt_li = []) => {
  const host = headerStrip(account[SMTP_HOST]),
    port = Number(account[SMTP_PORT]),
    tls_mode = tlsModeNormalize(account[SMTP_TLS]),
    auth_user = headerStrip(account[SMTP_ACCOUNT] ?? ''),
    auth_pass = passToString(account[SMTP_PASS]),
    sender = addrSanitize(account[SMTP_SENDER]),
    sender_name = headerStrip(account[SMTP_SENDER_NAME] ?? ''),
    raw_to = msg[MSG_TO],
    to_li = (Array.isArray(raw_to) ? raw_to : [raw_to]).map((addr) => addrSanitize(addr))
  if (!host) throw smtpErr(ERR_SMTP_PROTO, 'SMTP host is required')
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw smtpErr(ERR_SMTP_PROTO, 'Invalid SMTP port: ' + String(port))
  if (!to_li.length) throw smtpErr(ERR_SMTP_PROTO, 'At least one recipient is required')

  let cfg = SMTP_DEF
  if (opt_li?.length) {
    cfg = SMTP_DEF.slice()
    for (const [k, v] of opt_li) cfg[k] = v
  }
  const [raw_timeout, raw_helo, raw_insecure, ca, connect_fn] = cfg,
    timeout_ms = Number(raw_timeout),
    helo_domain = headerStrip(raw_helo || sender.slice(sender.lastIndexOf('@') + 1) || 'localhost'),
    insecure = Boolean(raw_insecure),
    tls_opt = [host, ca, insecure]

  await using sock = await sockOpen(host, port, timeout_ms, tls_mode, tls_opt, connect_fn)

  const [read, write] = sock,
    startTls = sock[SOCK_START_TLS],
    [replyRead, readerReset] = lineReaderCreate(read),
    cmd = async (line, ok_li, label) => {
      await write(ENC.encode(line + '\r\n'))
      return replyExpect(await replyRead(), ok_li, label)
    }

  replyExpect(await replyRead(), [220], 'GREETING')
  await write(ENC.encode('EHLO ' + helo_domain + '\r\n'))
  let ehlo = await replyRead()
  if (ehlo[0] === 500 || ehlo[0] === 502) ehlo = await cmd('HELO ' + helo_domain, [250], 'HELO')
  else replyExpect(ehlo, [250], 'EHLO')
  let [cap_set, auth_set] = ehloParse(ehlo[1])

  if (tls_mode === TLS_STARTTLS) {
    if (!cap_set.has('STARTTLS')) throw smtpErr(ERR_SMTP_PROTO, 'Server does not support STARTTLS')
    await cmd('STARTTLS', [220], 'STARTTLS')
    await startTls(host)
    readerReset()
    const ehlo2 = await cmd('EHLO ' + helo_domain, [250], 'EHLO')
    ;[cap_set, auth_set] = ehloParse(ehlo2[1])
  }

  if (auth_user) {
    if (auth_set.size === 0 || auth_set.has('PLAIN')) {
      const token = b64Encode(ENC.encode('\0' + auth_user + '\0' + auth_pass))
      await cmd('AUTH PLAIN ' + token, [235], 'AUTH')
    } else if (auth_set.has('LOGIN')) {
      await cmd('AUTH LOGIN', [334], 'AUTH')
      await cmd(b64Encode(ENC.encode(auth_user)), [334], 'AUTH')
      await cmd(b64Encode(ENC.encode(auth_pass)), [235], 'AUTH')
    } else {
      throw smtpErr(ERR_SMTP_AUTH, 'No supported SMTP AUTH mechanism')
    }
  }

  await cmd('MAIL FROM:<' + sender + '>', [250], 'MAIL FROM')
  for (let i = 0; i < to_li.length; ++i)
    await cmd('RCPT TO:<' + to_li[i] + '>', [250, 251], 'RCPT TO')
  await cmd('DATA', [354], 'DATA')
  const raw_msg = mimeBuild(
    sender,
    sender_name,
    to_li,
    msg[MSG_SUBJECT] ?? '',
    msg[MSG_TEXT] ?? '',
    msg[MSG_HTML] ?? ''
  )
  await write(dotStuff(raw_msg))
  replyExpect(await replyRead(), [250], 'DATA')
  try {
    await write(ENC.encode('QUIT\r\n'))
  } catch {}
}
