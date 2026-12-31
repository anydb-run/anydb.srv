// Keep option lookup independent of codecs and transport setup.
import { ERR_CONFIG, pgErr } from './pgErr.js'

export const PG_OPT_HOST = 1,
  PG_OPT_PORT = 2,
  PG_OPT_USER = 3,
  PG_OPT_PASSWORD = 4,
  PG_OPT_DATABASE = 5,
  PG_OPT_SSL = 6,
  PG_OPT_TLS = 7,
  PG_OPT_APPLICATION = 8,
  PG_OPT_CA = 9,
  PG_OPT_INSECURE = 10,
  PG_OPT_SOCKET = 11,
  PG_OPT_STARTUP = 12,
  SSL_DISABLE = 0,
  SSL_PREFER = 1,
  SSL_REQUIRE = 2,
  optUnpack = (def_li, opt_li) => {
    if (!opt_li?.length) return def_li
    const cfg = def_li.slice()
    for (const [k, v] of opt_li) cfg[k] = v
    return cfg
  },
  pgOptMerge = (base_li, opt_li) => {
    const map = new Map(base_li)
    for (const [k, v] of opt_li) map.set(k, v)
    return [...map]
  },
  pgEnvOpen = async (open, fallback, env, binding = fallback, opt_li = []) => {
    const target = env?.[binding]
    if (!target) throw pgErr(ERR_CONFIG, 'missing binding: ' + binding)
    return open(target, opt_li)
  }
