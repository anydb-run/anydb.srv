// Core auth credentials, verification codes, profile, and contact services via PG functions.
import { schemaTable } from '@anydb.run/pg/schema'
import { evtRecord } from '../../evt/src/log.js'
import { ACCEPTED, EMAIL, NOT_REGISTERED, PHONE, REJECTED, RESET, SIGNUP, SMS } from './const.js'
import { mailSend } from './mail.js'
import { pwdHash, pwdVerify } from './pwd.js'
import { sessionEnter } from './session.js'

const ENC = new TextEncoder(),
  CODE_TTL_SEC = 600,
  CODE_MAX_RETRY = 5,
  sha256 = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', ENC.encode(text))),
  codeGen = () => {
    const buf = crypto.getRandomValues(new Uint32Array(1))
    return String(100000 + (buf[0] % 900000))
  },
  targetNorm = (target = '') => target.trim().toLowerCase(),
  loginRead = async (query, schema, kind, norm) => {
    const [row] = await query(
      'SELECT uid::text AS uid, pwd_hash FROM ' +
        schemaTable(schema, 'auth_login_read') +
        '($1::u8, $2)',
      [kind, norm],
      [['uid', BigInt]]
    )
    return row ?? null
  }

export const codeSend = async (
    query,
    schema,
    kind,
    target,
    purpose,
    host = '',
    accept_lang = '',
    mail_tpl_map = null,
    is_logged_in = false
  ) => {
    const norm = targetNorm(target)
    if (!norm) return REJECTED
    const code = codeGen(),
      hash = await sha256(kind + ':' + purpose + ':' + norm + ':' + code)
    await query(
      'SELECT ' +
        schemaTable(schema, 'auth_code_upsert') +
        '($1::u8, $2, $3::u8, $4::hash32, $5::bigint)',
      [kind, norm, purpose, hash, CODE_TTL_SEC]
    )
    await mailSend(
      query,
      schema,
      kind,
      norm,
      purpose,
      code,
      host,
      accept_lang,
      mail_tpl_map,
      is_logged_in
    )
    return ACCEPTED
  },
  codeConsume = async (query, schema, kind, target, purpose, code = '') => {
    const norm = targetNorm(target),
      candidate = await sha256(kind + ':' + purpose + ':' + norm + ':' + code.trim()),
      [[ok]] = await query(
        'SELECT ' +
          schemaTable(schema, 'auth_code_verify') +
          '($1::u8, $2, $3::u8, $4::hash32, $5::int)',
        [kind, norm, purpose, candidate, CODE_MAX_RETRY]
      )
    return Boolean(ok)
  },
  authLogin = async (query, schema, device_id, env_id, channel, account, password) => {
    const row = await loginRead(query, schema, channel, targetNorm(account))
    if (!row) return NOT_REGISTERED
    const [uid, pwd_hash] = row
    if (!pwd_hash || !(await pwdVerify(password, pwd_hash))) return REJECTED
    return sessionEnter(query, schema, device_id, env_id, uid, channel)
  },
  authSms = async (query, schema, device_id, env_id, account, code) => {
    const norm = targetNorm(account)
    if (!(await codeConsume(query, schema, PHONE, norm, SMS, code))) return REJECTED
    const row = await loginRead(query, schema, PHONE, norm)
    if (!row) return NOT_REGISTERED
    return sessionEnter(query, schema, device_id, env_id, row[0], SMS)
  },
  authSignup = async (
    query,
    schema,
    device_id,
    env_id,
    channel,
    account,
    name = '',
    password,
    code
  ) => {
    const norm = targetNorm(account)
    if (!(await codeConsume(query, schema, channel, norm, SIGNUP, code))) return REJECTED
    if (await loginRead(query, schema, channel, norm)) return REJECTED
    const clean_name = name.trim(),
      hash = await pwdHash(password),
      evt_id = await evtRecord(query, schema, 'auth.auth_user.signup', 0, env_id, {
        channel,
        name: clean_name
      }),
      [[uid]] = await query(
        'SELECT ' +
          schemaTable(schema, 'auth_user_signup') +
          '($1, $2, $3::u8, $4, $5::u64)::text AS id',
        [clean_name, hash, channel, norm, evt_id],
        [['id', BigInt]]
      )
    return sessionEnter(query, schema, device_id, env_id, uid, channel)
  },
  authReset = async (query, schema, env_id, channel, account, password, code) => {
    const norm = targetNorm(account)
    if (!(await codeConsume(query, schema, channel, norm, RESET, code))) return REJECTED
    const row = await loginRead(query, schema, channel, norm)
    if (!row) return NOT_REGISTERED
    const uid = row[0],
      evt_id = await evtRecord(query, schema, 'auth.auth_user.reset', uid, env_id, { channel })
    await query('SELECT ' + schemaTable(schema, 'auth_user_pwd_set') + '($1::u64, $2, $3::u64)', [
      uid,
      await pwdHash(password),
      evt_id
    ])
    return ACCEPTED
  },
  userProfile = async (query, schema, uid, avatar_load) => {
    const [row] = await query(
      'SELECT name, has_pwd, contacts FROM ' +
        schemaTable(schema, 'auth_user_profile') +
        '($1::u64)',
      [uid]
    )
    if (!row) return null
    const [name, has_pwd, contacts] = row,
      email_li = [],
      phone_li = []
    for (const [kind, val, is_primary] of contacts ?? []) {
      if (Number(kind) === EMAIL) email_li.push([val, Boolean(is_primary)])
      else if (Number(kind) === PHONE) phone_li.push([val, Boolean(is_primary)])
    }
    const avatar_meta = avatar_load ? await avatar_load(query, schema, uid) : null
    return [name, email_li, phone_li, avatar_meta, Boolean(has_pwd)]
  },
  userNameSet = async (query, schema, uid, env_id, name = '') => {
    const clean = name.trim(),
      evt_id = await evtRecord(query, schema, 'auth.auth_user.rename', uid, env_id, {
        name: clean
      })
    await query('SELECT ' + schemaTable(schema, 'auth_user_rename') + '($1::u64, $2, $3::u64)', [
      uid,
      clean,
      evt_id
    ])
    return ACCEPTED
  },
  userPasswordSet = async (query, schema, uid, env_id, current_pwd, next_pwd) => {
    const [row] = await query(
      'SELECT pwd_hash FROM ' + schemaTable(schema, 'auth_user') + ' WHERE id = $1::u64',
      [uid]
    )
    if (!row) return REJECTED
    if (row[0] && !(await pwdVerify(current_pwd, row[0]))) return REJECTED
    const evt_id = await evtRecord(query, schema, 'auth.auth_user.password', uid, env_id)
    await query('SELECT ' + schemaTable(schema, 'auth_user_pwd_set') + '($1::u64, $2, $3::u64)', [
      uid,
      await pwdHash(next_pwd),
      evt_id
    ])
    return ACCEPTED
  },
  contactSave = async (query, schema, uid, env_id, kind, previous, next, code) => {
    const norm_next = targetNorm(next),
      norm_prev = previous ? targetNorm(previous) : ''
    if (!(await codeConsume(query, schema, kind, norm_next, SIGNUP, code))) return REJECTED
    const evt_id = await evtRecord(query, schema, 'auth.auth_contact.save', uid, env_id, {
        kind,
        replaced: Boolean(norm_prev)
      }),
      [[ok]] = await query(
        'SELECT ' + schemaTable(schema, 'auth_contact_save') + '($1::u64, $2::u8, $3, $4, $5::u64)',
        [uid, kind, norm_prev, norm_next, evt_id]
      )
    return ok ? ACCEPTED : REJECTED
  },
  contactPromote = async (query, schema, uid, env_id, kind, val) => {
    const evt_id = await evtRecord(query, schema, 'auth.auth_contact.promote', uid, env_id, {
        kind
      }),
      [[ok]] = await query(
        'SELECT ' + schemaTable(schema, 'auth_contact_promote') + '($1::u64, $2::u8, $3, $4::u64)',
        [uid, kind, targetNorm(val), evt_id]
      )
    return ok ? ACCEPTED : REJECTED
  },
  contactRemove = async (query, schema, uid, env_id, kind, val) => {
    const evt_id = await evtRecord(query, schema, 'auth.auth_contact.remove', uid, env_id, {
        kind
      }),
      [[ok]] = await query(
        'SELECT ' + schemaTable(schema, 'auth_contact_remove') + '($1::u64, $2::u8, $3, $4::u64)',
        [uid, kind, targetNorm(val), evt_id]
      )
    return ok ? ACCEPTED : REJECTED
  }
