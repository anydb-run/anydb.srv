// Site CRUD, multi-host binding, online module toggling, and schema provisioning.
import { schemaAssert, schemaTable } from '@anydb.run/pg/schema'
import { modClosureResolve, schemaDrop, schemaSync } from '@anydb.run/gen/upgrade.js'
import { evtRecord } from '../../evt/src/log.js'
import {
  smtpAdd,
  smtpItemValidate,
  smtpList,
  smtpRm,
  smtpSeed,
  smtpTest,
  smtpTplList,
  smtpTplRm,
  smtpTplSet,
  smtpUpdate
} from '../../smtp/src/service.js'
import { hostCacheDrop, hostNormalize } from './hostRoute.js'

export const SITE_STATUS_OFF = 0,
  SITE_STATUS_ON = 1

const nowSec = () => Math.floor(Date.now() / 1000),
  modNames = (unit_li) =>
    unit_li
      .values()
      .map((unit) => unit[0])
      .filter((m) => m !== 'site')
      .toArray(),
  siteOwnedRead = async (query, base_schema, owner_id, site_id) => {
    const tbl = schemaTable(base_schema, 'site'),
      [row] = await query(
        'SELECT id::text AS id, schema_name, status, name FROM ' +
          tbl +
          ' WHERE id = $1::u64 AND owner_id = $2::u64 LIMIT 1',
        [site_id, owner_id],
        [['id', BigInt]]
      )
    if (!row) throw Error('Site not found or forbidden')
    return row
  },
  siteHostsDrop = async (query, base_schema, site_id) => {
    const tbl = schemaTable(base_schema, 'site_host'),
      row_li = await query('SELECT host FROM ' + tbl + ' WHERE site_id = $1::u64', [site_id])
    for (let i = 0; i < row_li.length; ++i) hostCacheDrop(row_li[i][0])
  }

export const siteList = async (query, base_schema, owner_id) => {
    const row_li = await query(
      'SELECT id::text AS id, name, schema_name, status, host_li, mod_li FROM ' +
        schemaTable(base_schema, 'site_list') +
        '($1::u64)',
      [owner_id],
      [['id', BigInt]]
    )
    return row_li.map(([id, name, schema_name, status, host_li, mod_li]) => [
      String(id),
      name,
      schema_name,
      Number(status),
      host_li ?? [],
      mod_li ?? []
    ])
  },
  siteCreate = async (
    query,
    base_schema,
    owner_id,
    env_id,
    name = '',
    host_li,
    mod_name_li,
    mod_map,
    smtp_li = []
  ) => {
    const filtered_li = mod_name_li.filter((m) => m !== 'site'),
      unit_li = modClosureResolve(filtered_li, mod_map),
      resolved_mod_li = modNames(unit_li),
      has_smtp = resolved_mod_li.includes('smtp'),
      norm_host_li = []
    if (has_smtp) {
      if (!Array.isArray(smtp_li) || !smtp_li.length)
        throw Error('SMTP configuration is required when auth or smtp module is enabled')
      for (let i = 0; i < smtp_li.length; ++i) smtpItemValidate(smtp_li[i])
    }
    for (let i = 0; i < host_li.length; ++i) {
      const h = hostNormalize(host_li[i])
      if (!h) throw Error('Invalid host name: ' + String(host_li[i]))
      norm_host_li.push(h)
    }
    const site_tbl = schemaTable(base_schema, 'site'),
      host_tbl = schemaTable(base_schema, 'site_host'),
      evt_id = await evtRecord(query, base_schema, 'site.site.create', owner_id, env_id, {
        name,
        host_li: norm_host_li,
        mod_li: resolved_mod_li
      }),
      [[site_id]] = await query(
        "SELECT nextval('" + base_schema + ".site_id_seq')::text AS id",
        [],
        [['id', BigInt]]
      ),
      schema_name = schemaAssert('site' + String(site_id))
    await query(
      'INSERT INTO ' +
        site_tbl +
        ' (id, owner_id, name, schema_name, status, evt_id) VALUES ($1::u64, $2::u64, $3, $4, 1::u8, $5::u64)',
      [site_id, owner_id, name.trim(), schema_name, evt_id]
    )
    for (let i = 0; i < norm_host_li.length; ++i) {
      await query(
        'INSERT INTO ' + host_tbl + ' (host, site_id, evt_id) VALUES ($1, $2::u64, $3::u64)',
        [norm_host_li[i], site_id, evt_id]
      )
      hostCacheDrop(norm_host_li[i])
    }
    await schemaSync(query, schema_name, base_schema, resolved_mod_li, mod_map, 2, site_id, evt_id)
    if (has_smtp) await smtpSeed(query, schema_name, owner_id, null, smtp_li)
    return [String(site_id), schema_name, norm_host_li, resolved_mod_li]
  },
  siteUpdate = async (query, base_schema, owner_id, env_id, site_id, name = '', status) => {
    await siteOwnedRead(query, base_schema, owner_id, site_id)
    const clean_name = name.trim(),
      next_status = status ? SITE_STATUS_ON : SITE_STATUS_OFF,
      evt_id = await evtRecord(query, base_schema, 'site.site.update', owner_id, env_id, {
        site_id: String(site_id),
        name: clean_name,
        status: next_status
      })
    await query(
      'UPDATE ' +
        schemaTable(base_schema, 'site') +
        ' SET name = $2, status = $3::u8, evt_id = $4::u64 WHERE id = $1::u64',
      [site_id, clean_name, next_status, evt_id]
    )
    await siteHostsDrop(query, base_schema, site_id)
    return [String(site_id), clean_name, next_status]
  },
  siteModSet = async (
    query,
    base_schema,
    owner_id,
    env_id,
    site_id,
    mod_name,
    enabled,
    mod_map
  ) => {
    if (mod_name === 'site') throw Error('Cannot toggle base site module on tenant')
    const [, schema_name] = await siteOwnedRead(query, base_schema, owner_id, site_id),
      mod_tbl = schemaTable(base_schema, 'site_mod'),
      evt_id = await evtRecord(query, base_schema, 'site.site_mod.set', owner_id, env_id, {
        site_id: String(site_id),
        mod_name,
        enabled: Boolean(enabled)
      })
    if (enabled) {
      const dep_name_li = modNames(modClosureResolve([mod_name], mod_map))
      await schemaSync(query, schema_name, base_schema, dep_name_li, mod_map, 2, site_id, evt_id)
    } else {
      await query(
        'UPDATE ' +
          mod_tbl +
          ' SET enabled = false, updated_at = $3::u64, evt_id = $4::u64 WHERE site_id = $1::u64 AND mod_name = $2',
        [site_id, mod_name, nowSec(), evt_id]
      )
    }
    await siteHostsDrop(query, base_schema, site_id)
    return [String(site_id), mod_name, Boolean(enabled)]
  },
  siteHostAdd = async (query, base_schema, owner_id, env_id, site_id, raw_host) => {
    await siteOwnedRead(query, base_schema, owner_id, site_id)
    const host = hostNormalize(raw_host)
    if (!host) throw Error('Invalid host name')
    const evt_id = await evtRecord(query, base_schema, 'site.site_host.add', owner_id, env_id, {
      site_id: String(site_id),
      host
    })
    await query(
      'INSERT INTO ' +
        schemaTable(base_schema, 'site_host') +
        ' (host, site_id, evt_id) VALUES ($1, $2::u64, $3::u64)',
      [host, site_id, evt_id]
    )
    hostCacheDrop(host)
    return [String(site_id), host]
  },
  siteHostRm = async (query, base_schema, owner_id, env_id, site_id, raw_host) => {
    await siteOwnedRead(query, base_schema, owner_id, site_id)
    const host = hostNormalize(raw_host)
    if (!host) throw Error('Invalid host name')
    await query(
      'DELETE FROM ' +
        schemaTable(base_schema, 'site_host') +
        ' WHERE site_id = $1::u64 AND host = $2',
      [site_id, host]
    )
    await evtRecord(query, base_schema, 'site.site_host.rm', owner_id, env_id, {
      site_id: String(site_id),
      host
    })
    hostCacheDrop(host)
    return [String(site_id), host]
  },
  siteRm = async (query, base_schema, owner_id, env_id, site_id) => {
    const [, schema_name] = await siteOwnedRead(query, base_schema, owner_id, site_id)
    await siteHostsDrop(query, base_schema, site_id)
    await schemaDrop(query, schema_name, base_schema, site_id)
    await query('DELETE FROM ' + schemaTable(base_schema, 'site') + ' WHERE id = $1::u64', [
      site_id
    ])
    await evtRecord(query, base_schema, 'site.site.rm', owner_id, env_id, {
      site_id: String(site_id),
      schema_name
    })
    return [String(site_id), schema_name]
  },
  siteSmtpList = async (query, base_schema, owner_id, site_id) => {
    const [, schema_name] = await siteOwnedRead(query, base_schema, owner_id, site_id)
    return smtpList(query, schema_name)
  },
  siteSmtpAdd = async (
    query,
    base_schema,
    owner_id,
    _env_id,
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
  ) => {
    const [, schema_name] = await siteOwnedRead(query, base_schema, owner_id, site_id)
    return smtpAdd(
      query,
      schema_name,
      owner_id,
      null,
      host,
      port,
      tls,
      account,
      pass,
      sender,
      sender_name,
      priority,
      enabled
    )
  },
  siteSmtpUpdate = async (
    query,
    base_schema,
    owner_id,
    _env_id,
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
  ) => {
    const [, schema_name] = await siteOwnedRead(query, base_schema, owner_id, site_id)
    return smtpUpdate(
      query,
      schema_name,
      owner_id,
      null,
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
    )
  },
  siteSmtpRm = async (query, base_schema, owner_id, _env_id, site_id, id) => {
    const [, schema_name] = await siteOwnedRead(query, base_schema, owner_id, site_id)
    return smtpRm(query, schema_name, owner_id, null, id)
  },
  siteSmtpTest = async (query, base_schema, owner_id, site_id, to, accept_lang = '') => {
    const [, schema_name] = await siteOwnedRead(query, base_schema, owner_id, site_id)
    return smtpTest(query, schema_name, to, accept_lang)
  },
  siteSmtpTplList = async (query, base_schema, owner_id, site_id, mail_tpl_map = null) => {
    const [, schema_name] = await siteOwnedRead(query, base_schema, owner_id, site_id)
    return smtpTplList(query, schema_name, mail_tpl_map)
  },
  siteSmtpTplSet = async (
    query,
    base_schema,
    owner_id,
    _env_id,
    site_id,
    tpl_key,
    lang,
    subject,
    body
  ) => {
    const [, schema_name] = await siteOwnedRead(query, base_schema, owner_id, site_id)
    return smtpTplSet(query, schema_name, owner_id, null, tpl_key, lang, subject, body)
  },
  siteSmtpTplRm = async (query, base_schema, owner_id, _env_id, site_id, tpl_key, lang) => {
    const [, schema_name] = await siteOwnedRead(query, base_schema, owner_id, site_id)
    return smtpTplRm(query, schema_name, owner_id, null, tpl_key, lang)
  }
