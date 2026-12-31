// Schema migration runner loading <dir>/conf/*.js before resolving PG_URL.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import open from '@anydb.run/pg/sql'
import {
  BATCH_OPT_CONCURRENCY,
  BATCH_OPT_SCHEMA_LI,
  schemaSync,
  tenantUpgradeBatch
} from '@anydb.run/gen/upgrade.js'
import { evtKindSync } from '@anydb.run/gen/evtIdGen.js'
import { confEnvLoad } from '../lib/conf.js'
import optUnpack from '../lib/opt.js'
import { pgUrlResolve } from '../lib/pgUrl.js'

export const MIG_OPT_BASE_ONLY = 0,
  MIG_OPT_TENANTS_ONLY = 1,
  MIG_OPT_SCHEMA = 2,
  MIG_OPT_CONCURRENCY = 3,
  MIG_OPT_PG_URL = 4,
  MIG_OPT_ENV = 5,
  MIG_RES_BASE = 0,
  MIG_RES_TENANT = 1

const MIG_DEF = [false, false, '', 8, '', 'dev'],
  genLoad = async (dir) => {
    const gen_dir = join(dir, 'gen'),
      [init_mod, map_mod] = await Promise.all([
        import(pathToFileURL(join(gen_dir, 'init.js')).href),
        import(pathToFileURL(join(gen_dir, 'mod_map.js')).href)
      ])
    return [init_mod.BASE_SCHEMA, init_mod.BASE_MOD_LI, init_mod.EVT_NAME_LI, map_mod.default]
  }

export default async (dir, opt_li) => {
  const [raw_base_only, raw_tenants_only, schema_raw, concurrency, raw_pg_url, env_name] =
      optUnpack(MIG_DEF, opt_li),
    base_only = Boolean(raw_base_only),
    tenants_only = Boolean(raw_tenants_only),
    env_obj = await confEnvLoad(dir, env_name),
    pg_url = raw_pg_url || pgUrlResolve(env_obj),
    [base_schema, base_mod_li, evt_name_li, mod_map] = await genLoad(dir)
  let base_res = null,
    tenant_res = null
  if (!tenants_only) {
    await using db = await open(pg_url)
    const [query] = db
    base_res = await schemaSync(query, base_schema, base_schema, base_mod_li, mod_map)
    if (evt_name_li.length) await evtKindSync(query, base_schema, evt_name_li)
    if (mod_map.has('smtp')) {
      const smtp_conf_file = join(dir, 'conf/smtp.js')
      if (existsSync(smtp_conf_file)) {
        const smtp_li = (await import(pathToFileURL(smtp_conf_file).href + '?t=' + Date.now()))
          .default
        if (Array.isArray(smtp_li) && smtp_li.length) {
          const { smtpSeed } = await import('@anydb.run/mod/smtp/src/service.js')
          await smtpSeed(query, base_schema, 0n, null, smtp_li)
        }
      }
    }
  }
  if (!base_only && mod_map.has('site')) {
    const batch_opt_li = [[BATCH_OPT_CONCURRENCY, concurrency]]
    if (schema_raw) {
      const schema_li = Array.isArray(schema_raw) ? schema_raw : [schema_raw]
      batch_opt_li.push([BATCH_OPT_SCHEMA_LI, schema_li])
    }
    tenant_res = await tenantUpgradeBatch(() => open(pg_url), base_schema, mod_map, batch_opt_li)
  } else if (!base_only) {
    tenant_res = [[], [], []]
  }
  return [base_res, tenant_res]
}
