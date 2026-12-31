// Load a single config file from explicit path or <dir>/conf/<env>.js without overriding process.env.
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

let import_seq = 0

const ENV_NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i,
  freshImport = (file) => {
    // Bun drops the cache key when resolving a file URL.
    const spec = process.versions.bun ? file : pathToFileURL(file).href
    return import(spec + '?t=' + Date.now() + '-' + ++import_seq)
  },
  isScalar = (val) =>
    typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean',
  isFilePath = (spec) => spec.includes('/') || spec.includes('\\') || spec.endsWith('.js'),
  fileImportEntries = async (file, out) => {
    const mod = await freshImport(file)
    for (const [key, val] of Object.entries(mod)) {
      if (key === 'default') {
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          for (const [dk, dv] of Object.entries(val)) {
            if (isScalar(dv)) out[dk] = String(dv)
          }
        }
        continue
      }
      if (isScalar(val)) out[key] = String(val)
    }
  }

export const confEnvLoad = async (dir, conf_spec = 'dev', base_env = process.env) => {
    const abs_dir = resolve(dir),
      spec = String(conf_spec || 'dev'),
      conf_vals = {}
    let conf_file = ''
    if (isFilePath(spec)) {
      conf_file = resolve(abs_dir, spec)
      if (!existsSync(conf_file)) throw Error('Config file not found: ' + conf_file)
    } else {
      if (!ENV_NAME_RE.test(spec)) throw Error('Invalid conf env name: ' + spec)
      conf_file = join(abs_dir, 'conf', spec + '.js')
    }
    if (existsSync(conf_file)) await fileImportEntries(conf_file, conf_vals)
    const merged = { ...conf_vals }
    for (const [key, val] of Object.entries(base_env ?? {})) {
      if (val !== undefined) merged[key] = val
    }
    return merged
  },
  // Loads optional conf/mailTestTo.js array into env_obj.MAIL_TEST_TO without overriding explicit env.
  mailTestToLoad = async (dir, env_obj) => {
    if (!env_obj || env_obj.MAIL_TEST_TO !== undefined) return env_obj
    const mail_to_file = join(resolve(dir), 'conf/mailTestTo.js')
    if (!existsSync(mail_to_file)) return env_obj
    const mail_to_mod = await freshImport(mail_to_file)
    if (!Array.isArray(mail_to_mod.default))
      throw Error('conf/mailTestTo.js must default-export an array: ' + mail_to_file)
    if (mail_to_mod.default.length) {
      const joined = mail_to_mod.default
        .map((v) => String(v ?? '').trim())
        .filter(Boolean)
        .join(',')
      if (joined) env_obj.MAIL_TEST_TO = joined
    }
    return env_obj
  }
