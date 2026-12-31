// Five-step deploy pipeline: validate -> migrate -> static evt_id.prod.js -> build -> upload.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import write from '@3-/write'
import { srvApiOrigin } from '@anydb.run/build'
import open from '@anydb.run/pg/sql'
import { evtIdProdEmit } from '@anydb.run/gen/evtIdGen.js'
import { confEnvLoad, mailTestToLoad } from '../lib/conf.js'
import optUnpack from '../lib/opt.js'
import { pgUrlResolve } from '../lib/pgUrl.js'
import migrateRun, { MIG_OPT_BASE_ONLY, MIG_OPT_PG_URL } from './migrate.js'

const DEPLOY_DEF = [null, fetch, false, false, ''],
  DEPLOY_SECRET_KEYS = ['MAIL_TEST_TO', 'SSLOPS_MASTER_KEY', 'ANYDB_MASTER_KEY']

export const DEPLOY_OPT_ENV = 0,
  DEPLOY_OPT_REQUEST = 1,
  DEPLOY_OPT_SKIP_MIGRATE = 2,
  DEPLOY_OPT_BASE_ONLY = 3,
  DEPLOY_OPT_ENV_NAME = 4,
  DEPLOY_RES_NAME = 0,
  DEPLOY_RES_EVT_FILE = 1,
  DEPLOY_RES_TARGET = 2,
  deploySecretLi = (env_obj) => {
    const out = []
    for (let i = 0; i < DEPLOY_SECRET_KEYS.length; ++i) {
      const key = DEPLOY_SECRET_KEYS[i],
        val = env_obj?.[key]
      if (val !== undefined && val !== null && String(val).trim()) out.push([key, String(val)])
    }
    return out
  },
  deployTargetRun = async (
    norm_target,
    dir,
    name,
    srv_api,
    pg_url,
    env_obj,
    request,
    prod_evt_path,
    secret_li = []
  ) => {
    if (norm_target === 'cloudflare') {
      const {
          CF_OPT_ENV,
          CF_OPT_PROD_EVT,
          CF_OPT_REQUEST,
          CF_OPT_SECRET_LI,
          default: deployCf
        } = await import('@anydb.run/deploy-cloudflare'),
        cf_opt_li = [
          [CF_OPT_ENV, env_obj],
          [CF_OPT_REQUEST, request],
          [CF_OPT_PROD_EVT, prod_evt_path]
        ]
      if (secret_li.length) cf_opt_li.push([CF_OPT_SECRET_LI, secret_li])
      const res = await deployCf(dir, name, srv_api, pg_url, cf_opt_li)
      return [name, prod_evt_path, res]
    }
    const {
        ANYDB_OPT_ENV,
        ANYDB_OPT_PROD_EVT,
        ANYDB_OPT_REQUEST,
        ANYDB_OPT_SECRET_LI,
        default: deployAnydb
      } = await import('@anydb.run/deploy-anydb'),
      anydb_opt_li = [
        [ANYDB_OPT_ENV, env_obj],
        [ANYDB_OPT_REQUEST, request],
        [ANYDB_OPT_PROD_EVT, prod_evt_path]
      ]
    if (secret_li.length) anydb_opt_li.push([ANYDB_OPT_SECRET_LI, secret_li])
    const res = await deployAnydb(dir, name, srv_api, anydb_opt_li)
    return [name, prod_evt_path, res]
  }

export default async (dir, target, opt_li = []) => {
  const norm_target = target === 'cf' ? 'cloudflare' : target
  if (norm_target !== 'cloudflare' && norm_target !== 'anydb')
    throw Error('Deploy target must be cloudflare or anydb')
  const [raw_env, request, raw_skip_migrate, raw_base_only, raw_env_name] = optUnpack(
      DEPLOY_DEF,
      opt_li
    ),
    base_env = raw_env ?? process.env,
    env_name = raw_env_name || norm_target,
    env_obj = await confEnvLoad(dir, env_name, base_env)
  await mailTestToLoad(dir, env_obj)
  const secret_li = deploySecretLi(env_obj),
    skip_migrate = Boolean(raw_skip_migrate),
    base_only = Boolean(raw_base_only),
    name = (env_obj?.WORKER_NAME || '').trim(),
    srv_api = srvApiOrigin((env_obj?.SRV_API || '').trim()),
    pg_url = pgUrlResolve(env_obj)
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw Error('Invalid WORKER_NAME')
  if (!skip_migrate) {
    const mig_opt_li = [[MIG_OPT_PG_URL, pg_url]]
    if (base_only) mig_opt_li.push([MIG_OPT_BASE_ONLY, true])
    await migrateRun(dir, mig_opt_li)
  }
  const gen_dir = join(dir, 'gen'),
    init_mod = await import(pathToFileURL(join(gen_dir, 'init.js')).href),
    prod_evt_path = join(gen_dir, 'evt_id.prod.js')
  await using db = await open(pg_url)
  const [query] = db,
    prod_code = await evtIdProdEmit(query, init_mod.BASE_SCHEMA, init_mod.EVT_NAME_LI)
  mkdirSync(gen_dir, { recursive: true })
  await write(prod_evt_path, prod_code)
  return deployTargetRun(
    norm_target,
    dir,
    name,
    srv_api,
    pg_url,
    env_obj,
    request,
    prod_evt_path,
    secret_li
  )
}
