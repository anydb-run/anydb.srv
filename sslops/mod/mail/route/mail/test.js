// Privileged, allowlist-restricted, rate-limited SMTP delivery test endpoint.
import { MAIL_P_STYLE, mailHtmlWrap } from '@anydb.run/gen/mailStyle.js'
import { schemaAssert, schemaTable } from '@anydb.run/pg/schema'
import { evtRecord } from '@anydb.run/mod/evt/src/log.js'
import { hostNormalize } from '@anydb.run/mod/site/src/hostRoute.js'
import {
  ERR_SMTP_AUTH,
  ERR_SMTP_CONN,
  ERR_SMTP_EMPTY,
  ERR_SMTP_PROTO,
  ERR_SMTP_REJECT,
  SMTP_OPT_TIMEOUT_MS
} from '@anydb.run/mod/smtp/src/const.js'
import { smtpSendRaw } from '@anydb.run/mod/smtp/src/service.js'

const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i,
  MAX_RECIPIENTS = 10,
  MAX_TO_RAW_LEN = 2048,
  MAX_SUBJECT_LEN = 64,
  MAX_BODY_LEN = 200,
  MAX_NOTE_LEN = 64,
  DEFAULT_RATE_WINDOW_MS = 60_000,
  DEFAULT_UID_RATE_MAX = 5,
  DEFAULT_IP_RATE_MAX = 10,
  DEFAULT_DEADLINE_MS = 10_000,
  MIN_DEADLINE_MS = 50,
  MAX_DEADLINE_MS = 30_000,
  MAX_RL_ENTRIES = 4096,
  JSON_HDR = { 'content-type': 'application/json', 'cache-control': 'no-store' },
  rl_map = new Map(),
  jsonErr = (status, code) =>
    new Response(JSON.stringify({ ok: false, error: code }), {
      status,
      headers: JSON_HDR
    }),
  isZhLang = (accept_lang = '') => accept_lang.toLowerCase().startsWith('zh'),
  escHtml = (text) =>
    String(text)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;'),
  sanitizeTag = (raw) => {
    const clean = String(raw ?? '')
      .replaceAll(/[\r\n\t]+/g, ' ')
      .replaceAll(/https?:\/\/\S+/gi, '[redacted-url]')
      .trim()
    return clean.length > MAX_NOTE_LEN ? clean.slice(0, MAX_NOTE_LEN) : clean
  },
  listItems = (raw) => {
    if (Array.isArray(raw)) return raw.map((v) => String(v ?? '').trim()).filter(Boolean)
    return String(raw ?? '')
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  },
  positiveInt = (raw, fallback, min, max) => {
    const num = Number(raw)
    if (!Number.isFinite(num) || num < min) return fallback
    return Math.min(max, Math.floor(num))
  },
  adminUidSetBuild = (env) => {
    const raw = env?.MAIL_ADMIN_UIDS
    if (raw === undefined || raw === null) return new Set([1n])
    const items = listItems(raw),
      out = new Set()
    for (let i = 0; i < items.length; ++i) {
      if (!/^\d+$/.test(items[i])) continue
      const parsed = BigInt(items[i])
      if (parsed > 0n) out.add(parsed)
    }
    return out
  },
  allowlistBuild = (env) => {
    const email_set = new Set(),
      domain_set = new Set()
    for (const item of listItems(env?.MAIL_TEST_TO)) {
      const norm = item.toLowerCase()
      if (EMAIL_RE.test(norm)) email_set.add(norm)
      else {
        const host = hostNormalize(norm.startsWith('@') ? norm.slice(1) : norm)
        if (host) domain_set.add(host)
      }
    }
    for (const item of listItems(env?.MAIL_TEST_ALLOW_DOMAINS)) {
      const host = hostNormalize(item.toLowerCase().replace(/^@/, ''))
      if (host) domain_set.add(host)
    }
    return [email_set, domain_set]
  },
  rlHit = (key, now, window_ms, max_cnt) => {
    const prev = rl_map.get(key)
    if (prev && prev[0] > now) {
      if (prev[1] >= max_cnt) return true
      prev[1] += 1
      return false
    }
    if (rl_map.size >= MAX_RL_ENTRIES) {
      for (const [k, v] of rl_map.entries()) {
        if (v[0] <= now) rl_map.delete(k)
      }
      while (rl_map.size >= MAX_RL_ENTRIES) {
        const oldest = rl_map.keys().next().value
        if (oldest === undefined) break
        rl_map.delete(oldest)
      }
    }
    rl_map.set(key, [now + window_ms, 1])
    return false
  },
  rateCheck = (env, uid_big, ip) => {
    const window_ms = positiveInt(
        env?.MAIL_TEST_RATE_WINDOW_MS,
        DEFAULT_RATE_WINDOW_MS,
        100,
        3_600_000
      ),
      uid_max = positiveInt(env?.MAIL_TEST_RATE_MAX, DEFAULT_UID_RATE_MAX, 1, 1000),
      ip_max = Math.max(
        uid_max,
        positiveInt(env?.MAIL_TEST_IP_RATE_MAX, DEFAULT_IP_RATE_MAX, 1, 1000)
      ),
      now = Date.now()
    if (rlHit('u:' + String(uid_big), now, window_ms, uid_max)) return false
    const clean_ip = String(ip ?? '').trim()
    if (clean_ip && rlHit('i:' + clean_ip, now, window_ms, ip_max)) return false
    return true
  },
  siteAuthAndHosts = async (query, base_schema, target_schema, uid_big, is_admin) => {
    const base = schemaAssert(base_schema),
      schema = schemaAssert(target_schema),
      site_tbl = schemaTable(base, 'site'),
      host_tbl = schemaTable(base, 'site_host')
    if (schema === base) {
      if (!is_admin) return [false, []]
      return [true, []]
    }
    if (!is_admin) {
      const [own_row] = await query(
        'SELECT 1 FROM ' +
          site_tbl +
          ' WHERE schema_name = $1 AND owner_id = $2::u64 AND status = 1::u8 LIMIT 1',
        [schema, uid_big]
      )
      if (!own_row) return [false, []]
    }
    const host_rows = await query(
        'SELECT h.host FROM ' +
          host_tbl +
          ' h INNER JOIN ' +
          site_tbl +
          ' s ON s.id = h.site_id WHERE s.schema_name = $1 AND s.status = 1::u8',
        [schema]
      ),
      bound_li = []
    for (let i = 0; i < host_rows.length; ++i) {
      const norm = hostNormalize(host_rows[i]?.[0])
      if (norm) bound_li.push(norm)
    }
    return [true, bound_li]
  },
  smtpErrCode = (err) => {
    const code = err?.code
    if (code === 'SEND_TIMEOUT') return 'SEND_TIMEOUT'
    if (code === ERR_SMTP_EMPTY) return 'SMTP_NOT_CONFIGURED'
    if (code === ERR_SMTP_AUTH) return 'SMTP_AUTH_FAILED'
    if (code === ERR_SMTP_CONN) return 'SMTP_CONNECT_FAILED'
    if (code === ERR_SMTP_PROTO) return 'SMTP_PROTOCOL_ERROR'
    if (code === ERR_SMTP_REJECT) return 'SMTP_REJECTED'
    if (String(err?.message ?? '').includes('No enabled SMTP account')) return 'SMTP_NOT_CONFIGURED'
    return 'SMTP_SEND_FAILED'
  },
  sendWithTimeout = (fn, timeout_ms) => {
    let timer = null
    const timeout_p = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = Error('SEND_TIMEOUT')
        err.code = 'SEND_TIMEOUT'
        reject(err)
      }, timeout_ms)
    })
    return Promise.race([fn(), timeout_p]).finally(() => {
      if (timer !== null) clearTimeout(timer)
    })
  }

export const mailTestRateReset = () => {
    rl_map.clear()
  },
  mailToParse = (raw) => {
    const src_li = Array.isArray(raw) ? raw : [raw],
      out = [],
      seen = new Set()
    let total_len = 0
    for (let i = 0; i < src_li.length; ++i) {
      const chunk = String(src_li[i] ?? '')
      total_len += chunk.length
      if (total_len > MAX_TO_RAW_LEN) throw Error('INVALID_RECIPIENT')
      for (const part of chunk.split(/[\s,;]+/)) {
        const addr = part.trim().toLowerCase()
        if (!addr || seen.has(addr)) continue
        if (!EMAIL_RE.test(addr)) throw Error('INVALID_RECIPIENT')
        seen.add(addr)
        out.push(addr)
        if (out.length > MAX_RECIPIENTS) throw Error('INVALID_RECIPIENT')
      }
    }
    if (!out.length) throw Error('INVALID_RECIPIENT')
    return out
  }

export default async (
  req,
  env,
  query,
  schema,
  base_schema,
  ip,
  uid,
  env_id,
  to_li,
  subject = '',
  body = ''
) => {
  let uid_big = 0n
  try {
    uid_big = BigInt(uid ?? 0)
  } catch {
    uid_big = 0n
  }
  if (uid_big <= 0n) return jsonErr(401, 'UNAUTHORIZED')

  const is_admin = adminUidSetBuild(env).has(uid_big),
    [allowed_role, bound_host_li] = await siteAuthAndHosts(
      query,
      base_schema || schema,
      schema,
      uid_big,
      is_admin
    )
  if (!allowed_role) return jsonErr(403, 'FORBIDDEN')

  if (!rateCheck(env, uid_big, ip)) return jsonErr(429, 'RATE_LIMITED')

  const sub_str = String(subject ?? ''),
    body_str = String(body ?? '')
  if (sub_str.length > MAX_SUBJECT_LEN || body_str.length > MAX_BODY_LEN)
    return jsonErr(400, 'PAYLOAD_TOO_LONG')

  let target_li
  try {
    target_li = mailToParse(to_li)
  } catch {
    return jsonErr(400, 'INVALID_RECIPIENT')
  }

  const [allow_email_set, allow_domain_set] = allowlistBuild(env)
  for (let i = 0; i < bound_host_li.length; ++i) allow_domain_set.add(bound_host_li[i])
  for (let i = 0; i < target_li.length; ++i) {
    const addr = target_li[i],
      domain = addr.slice(addr.indexOf('@') + 1)
    if (!allow_email_set.has(addr) && !allow_domain_set.has(domain))
      return jsonErr(400, 'RECIPIENT_NOT_ALLOWED')
  }

  const safe_site = bound_host_li[0] || hostNormalize(env?.MAIL_TEST_SITE) || 'anydb.run',
    is_zh = isZhLang(req?.headers?.get('accept-language') || ''),
    now_iso = new Date().toISOString(),
    safe_tag = sanitizeTag(body_str),
    mail_subject = is_zh ? 'AnyDB SSLOps 测试邮件' : 'AnyDB SSLOps Test Email',
    note_line = safe_tag ? (is_zh ? '\n备注：' + safe_tag : '\nNote: ' + safe_tag) : '',
    mail_text =
      (is_zh
        ? '这是一封来自站点 ' + safe_site + ' 的受控 SMTP 测试邮件。\n时间：' + now_iso
        : 'This is a controlled SMTP test email from site ' + safe_site + '.\nTime: ' + now_iso) +
      note_line,
    mail_html = mailHtmlWrap(
      '<p style="' + MAIL_P_STYLE + '">' + escHtml(mail_text).replaceAll('\n', '<br>') + '</p>'
    ),
    deadline_ms = positiveInt(
      env?.MAIL_TEST_DEADLINE_MS,
      DEFAULT_DEADLINE_MS,
      MIN_DEADLINE_MS,
      MAX_DEADLINE_MS
    ),
    deadline_at = Date.now() + deadline_ms,
    result_li = []
  let ok_cnt = 0,
    timed_out = false

  for (let i = 0; i < target_li.length; ++i) {
    const to = target_li[i],
      rem_ms = deadline_at - Date.now()
    if (rem_ms <= 0) {
      timed_out = true
      result_li.push([to, false, 0, 'SEND_TIMEOUT'])
      continue
    }
    const t0 = Date.now()
    try {
      await sendWithTimeout(
        () =>
          smtpSendRaw(query, schema, to, mail_subject, mail_text, mail_html, [
            [SMTP_OPT_TIMEOUT_MS, rem_ms]
          ]),
        rem_ms
      )
      ok_cnt++
      result_li.push([to, true, Date.now() - t0, ''])
    } catch (err) {
      const code = smtpErrCode(err)
      if (code === 'SEND_TIMEOUT') timed_out = true
      console.warn(
        '[mail.test] delivery failed',
        'schema=' + schema,
        'uid=' + String(uid_big),
        'code=' + code,
        'reply=' + Number(err?.reply_code ?? 0)
      )
      result_li.push([to, false, Date.now() - t0, code])
    }
  }

  await evtRecord(query, schema, 'mail.mail.test', uid_big, env_id, {
    total: target_li.length,
    ok: ok_cnt,
    timed_out
  })
  if (timed_out && ok_cnt === 0) return jsonErr(504, 'SEND_TIMEOUT')
  return [target_li.length, ok_cnt, result_li]
}
