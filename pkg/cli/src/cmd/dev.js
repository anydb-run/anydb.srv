// Local Node/Bun dev server loading <dir>/conf/*.js, optional HTTPS certs, and dynamic-platform watch restart.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import log from '@3-/log'
import { certEnsure } from '@anydb.run/cert'
import {
  CERT_CA_CRT,
  CERT_LEAF_CRT,
  CERT_LEAF_KEY,
  certDirDefault,
  certPaths
} from '@anydb.run/cert/path'
import { trustCheck } from '@anydb.run/cert/trust'
import serveStart, { SERVE_CERT, SERVE_HOST, SERVE_KEY, SERVE_PORT } from '@anydb.run/serve'
import watchExec from '@anydb.run/watch'
import { confEnvLoad, mailTestToLoad } from '../lib/conf.js'
import optUnpack from '../lib/opt.js'
import genRun from './gen.js'

const BIN_PATH = resolve(import.meta.dirname, '../../bin/anydb-srv.js'),
  DEV_DEF = [8787, '127.0.0.1', false, null, 'worker.js', false, 'dev']

export const DEV_OPT_PORT = 0,
  DEV_OPT_HOST = 1,
  DEV_OPT_HTTPS = 2,
  DEV_OPT_CERT_DIR = 3,
  DEV_OPT_ENTRY = 4,
  DEV_OPT_WATCH = 5,
  DEV_OPT_ENV = 6,
  devServe = async (dir, opt_li = []) => {
    const abs_dir = resolve(dir),
      [raw_port, hostname, raw_https, raw_cert_dir, entry, , env_name] = optUnpack(DEV_DEF, opt_li),
      port = Number(raw_port),
      https_on = Boolean(raw_https),
      cert_dir = raw_cert_dir ?? certDirDefault(),
      env_obj = await confEnvLoad(abs_dir, env_name)
    await mailTestToLoad(abs_dir, env_obj)
    for (const [key, val] of Object.entries(env_obj)) {
      if (process.env[key] === undefined) process.env[key] = val
    }
    await genRun(abs_dir)
    const worker_mod = await import(pathToFileURL(join(abs_dir, entry)).href + '?t=' + Date.now()),
      worker = worker_mod.default,
      serve_opt_li = [
        [SERVE_PORT, port],
        [SERVE_HOST, hostname]
      ]
    if (https_on) {
      const paths = certPaths(cert_dir)
      if (!existsSync(paths[CERT_LEAF_CRT]) || !existsSync(paths[CERT_LEAF_KEY])) {
        await certEnsure(cert_dir)
        log('generated local dev certs in ' + cert_dir)
      }
      if (!(await trustCheck(paths[CERT_CA_CRT])))
        log('local CA not trusted yet; run `anydb-srv cert install` for browser HTTPS trust')
      serve_opt_li.push(
        [SERVE_CERT, readFileSync(paths[CERT_LEAF_CRT])],
        [SERVE_KEY, readFileSync(paths[CERT_LEAF_KEY])]
      )
    }
    const srv = await serveStart((req) => worker.fetch(req, env_obj), serve_opt_li),
      proto = https_on ? 'https://' : 'http://'
    log('anydb-srv dev listening on ' + proto + hostname + ':' + srv[1])
    return srv
  }

export default async (dir, opt_li = []) => {
  const abs_dir = resolve(dir),
    [port, hostname, raw_https, cert_dir, , raw_watch, env_name] = optUnpack(DEV_DEF, opt_li)
  if (!raw_watch) return devServe(abs_dir, opt_li)
  const https_on = Boolean(raw_https),
    arg_li = [
      BIN_PATH,
      'dev',
      '--dir',
      abs_dir,
      '--no-watch',
      '--port',
      String(port),
      '--host',
      String(hostname),
      '--conf',
      String(env_name)
    ]
  if (https_on) arg_li.push('--https')
  if (cert_dir) arg_li.push('--cert-dir', String(cert_dir))
  return watchExec(abs_dir, process.execPath, arg_li)
}
