// Isomorphic per-site SMTP account, template override, and internal mail send services via PG functions.
import { MAIL_P_STYLE, mailHtmlWrap } from '@anydb.run/gen/mailStyle.js'
import { schemaTable } from '@anydb.run/pg/schema'
import smtpSendTry from '@anydb.run/smtp'
import { evtRecord } from '../../evt/src/log.js'
import { TLS_OFF, TLS_ON, TLS_STARTTLS } from './const.js'
import { mailRender } from './tpl.js'

const ENC = new TextEncoder(),
  EMPTY_U8 = new Uint8Array(0)
let transport = smtpSendTry

const passEncode = (raw) => (typeof raw === 'string' ? ENC.encode(raw) : raw || EMPTY_U8),
  isZhLang = (accept_lang = '') => accept_lang.toLowerCase().startsWith('zh')

export const smtpTransportSet = (fn) => {
    transport = fn || smtpSendTry
  },
  smtpItemValidate = (item) => {
    if (!Array.isArray(item) || item.length < 6)
      throw Error(
        'Invalid SMTP item: expected [host, port, tls, account, pass, sender, sender_name]'
      )
    const host = String(item[0] ?? '').trim(),
      port = Number(item[1] ?? 465),
      tls = Number(item[2] ?? TLS_ON),
      account = String(item[3] ?? '').trim(),
      pass_bytes = passEncode(item[4]),
      sender = String(item[5] ?? '').trim(),
      sender_name = String(item[6] ?? '').trim(),
      priority = item[7] === undefined ? 0 : Number(item[7]),
      enabled = item[8] === undefined ? true : Boolean(item[8])
    if (!host || /[\s\r\n]/.test(host)) throw Error('Invalid SMTP host')
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid SMTP port')
    if (tls !== TLS_OFF && tls !== TLS_ON && tls !== TLS_STARTTLS)
      throw Error('Invalid SMTP TLS mode')
    if (!sender || !sender.includes('@') || /[\s\r\n]/.test(sender))
      throw Error('Invalid SMTP sender email')
    if (!Number.isInteger(priority) || priority < 0 || priority > 65535)
      throw Error('Invalid SMTP priority')
    return [host, port, tls, account, pass_bytes, sender, sender_name, priority, enabled]
  },
  smtpCount = async (query, schema) => {
    const [[cnt]] = await query(
      'SELECT count(*)::text FROM ' + schemaTable(schema, 'smtp'),
      [],
      [[0, Number]]
    )
    return cnt
  },
  smtpList = async (query, schema) => {
    const row_li = await query(
      'SELECT id::text AS id, host, port, tls, account, has_pass, sender, sender_name, priority, enabled FROM ' +
        schemaTable(schema, 'smtp_list') +
        '()'
    )
    return row_li.map(
      ([id, host, port, tls, account, has_pass, sender, sender_name, priority, enabled]) => [
        String(id),
        host,
        Number(port),
        Number(tls),
        account,
        Boolean(has_pass),
        sender,
        sender_name,
        Number(priority),
        Boolean(enabled)
      ]
    )
  },
  smtpAdd = async (
    query,
    schema,
    uid,
    env_id,
    host,
    port,
    tls,
    account,
    pass,
    sender,
    sender_name = '',
    priority = 0,
    enabled = true
  ) => {
    const [h, p, t, acc, pass_bytes, snd, sname, prio, en] = smtpItemValidate([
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
      evt_id = await evtRecord(query, schema, 'smtp.smtp.add', uid, env_id, {
        host: h,
        port: p,
        tls: t,
        sender: snd
      }),
      [[id]] = await query(
        'SELECT ' +
          schemaTable(schema, 'smtp_add') +
          '($1, $2::u16, $3::u8, $4, $5, $6, $7, $8::u16, $9, $10::u64)::text AS id',
        [h, p, t, acc, pass_bytes, snd, sname, prio, en, evt_id],
        [['id', BigInt]]
      )
    return String(id)
  },
  smtpUpdate = async (
    query,
    schema,
    uid,
    env_id,
    id,
    host,
    port,
    tls,
    account,
    pass,
    sender,
    sender_name = '',
    priority = 0,
    enabled = true
  ) => {
    const keep_pass = pass === null || pass === undefined,
      [h, p, t, acc, pass_bytes, snd, sname, prio, en] = smtpItemValidate([
        host,
        port,
        tls,
        account,
        keep_pass ? '' : pass,
        sender,
        sender_name,
        priority,
        enabled
      ]),
      evt_id = await evtRecord(query, schema, 'smtp.smtp.update', uid, env_id, {
        id: String(id),
        host: h,
        port: p,
        tls: t,
        sender: snd
      }),
      [[ok]] = await query(
        'SELECT ' +
          schemaTable(schema, 'smtp_update') +
          '($1::u64, $2, $3::u16, $4::u8, $5, $6, $7, $8, $9::u16, $10, $11::u64)',
        [id, h, p, t, acc, keep_pass ? null : pass_bytes, snd, sname, prio, en, evt_id]
      )
    if (!ok) throw Error('SMTP account not found')
    return String(id)
  },
  smtpRm = async (query, schema, uid, env_id, id) => {
    const evt_id = await evtRecord(query, schema, 'smtp.smtp.rm', uid, env_id, {
        id: String(id)
      }),
      [[ok]] = await query('SELECT ' + schemaTable(schema, 'smtp_rm') + '($1::u64, $2::u64)', [
        id,
        evt_id
      ])
    if (!ok) throw Error('SMTP account not found')
    return String(id)
  },
  smtpSeed = async (query, schema, uid, env_id, item_li) => {
    if (!Array.isArray(item_li) || !item_li.length) return 0
    if ((await smtpCount(query, schema)) > 0) return 0
    const validated_li = item_li.map((item) => smtpItemValidate(item))
    for (let i = 0; i < validated_li.length; ++i) {
      const [h, p, t, acc, pass_bytes, snd, sname, prio, en] = validated_li[i]
      await smtpAdd(
        query,
        schema,
        uid,
        env_id,
        h,
        p,
        t,
        acc,
        pass_bytes,
        snd,
        sname,
        item_li[i][7] === undefined ? i : prio,
        en
      )
    }
    return validated_li.length
  },
  smtpAccountsLoad = async (query, schema) => {
    const row_li = await query(
      'SELECT host, port, tls, account, pass, sender, sender_name FROM ' +
        schemaTable(schema, 'smtp_enabled') +
        '()'
    )
    return row_li.map(([host, port, tls, account, pass, sender, sender_name]) => [
      host,
      Number(port),
      Number(tls),
      account,
      pass,
      sender,
      sender_name
    ])
  },
  smtpSendRaw = async (query, schema, to, subject, text, html, opt_li = []) => {
    const account_li = await smtpAccountsLoad(query, schema)
    if (!account_li.length) throw Error('No enabled SMTP account configured for schema ' + schema)
    return transport(account_li, [to, subject, text, html], opt_li)
  },
  smtpSend = async (query, schema, to, tpl_key, arg_li, accept_lang, mail_tpl_map, opt_li = []) => {
    const [subject, text, html] = await mailRender(
      query,
      schema,
      tpl_key,
      arg_li,
      accept_lang,
      mail_tpl_map
    )
    return smtpSendRaw(query, schema, to, subject, text, html, opt_li)
  },
  smtpTest = async (query, schema, to, accept_lang = '', opt_li = []) => {
    const is_zh = isZhLang(accept_lang),
      subject = is_zh ? 'SMTP 测试邮件' : 'SMTP Test Email',
      text = is_zh
        ? '这是一封测试邮件，说明当前站点 SMTP 配置可以正常发信。'
        : 'This is a test email confirming your site SMTP configuration works.',
      html = mailHtmlWrap('<p style="' + MAIL_P_STYLE + '">' + text + '</p>')
    return smtpSendRaw(query, schema, to, subject, text, html, opt_li)
  },
  smtpTplList = async (query, schema, mail_tpl_map = null) => {
    const row_li = await query(
        'SELECT tpl_key, lang, subject, body FROM ' + schemaTable(schema, 'smtp_tpl_list') + '()'
      ),
      sys_li = []
    if (mail_tpl_map) {
      for (const [tpl_key, [var_li, lang_map]] of mail_tpl_map.entries())
        sys_li.push([tpl_key, var_li, [...lang_map.keys()].sort()])
    }
    return [row_li, sys_li]
  },
  smtpTplSet = async (
    query,
    schema,
    uid,
    env_id,
    tpl_key = '',
    lang = '',
    subject = '',
    body = ''
  ) => {
    const key = tpl_key.trim(),
      lg = lang.trim().toLowerCase(),
      sub = subject.trim()
    if (!key || !lg || !sub) throw Error('Template key, lang, and subject are required')
    const evt_id = await evtRecord(query, schema, 'smtp.smtp_tpl.set', uid, env_id, {
      tpl_key: key,
      lang: lg
    })
    await query('SELECT ' + schemaTable(schema, 'smtp_tpl_set') + '($1, $2, $3, $4, $5::u64)', [
      key,
      lg,
      sub,
      body,
      evt_id
    ])
    return [key, lg]
  },
  smtpTplRm = async (query, schema, uid, env_id, tpl_key = '', lang = '') => {
    const key = tpl_key.trim(),
      lg = lang.trim().toLowerCase(),
      evt_id = await evtRecord(query, schema, 'smtp.smtp_tpl.rm', uid, env_id, {
        tpl_key: key,
        lang: lg
      })
    await query('SELECT ' + schemaTable(schema, 'smtp_tpl_rm') + '($1, $2, $3::u64)', [
      key,
      lg,
      evt_id
    ])
    return [key, lg]
  }
