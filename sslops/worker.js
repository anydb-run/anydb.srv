// Unified Worker entry for Cloudflare Workers, AnyDB Worker, and local Node/Bun dev.
import open from '@anydb.run/pg/sql'
import { deviceResolve, ipRead } from '@anydb.run/mod/device/src/extract.js'
import { captchaConsume } from '@anydb.run/mod/captcha/src/guard.js'
import { uidResolve } from '@anydb.run/mod/auth/src/session.js'
import {
  HOST_MOD_SET,
  HOST_SCHEMA,
  HOST_STATUS,
  hostResolve
} from '@anydb.run/mod/site/src/hostRoute.js'
import { BASE_SCHEMA } from './gen/init.js'
import MAIL_TPL from './gen/mail.js'
import MOD_MAP from './gen/mod_map.js'
import routeDispatch from './gen/router.js'

const U64_MAX = '18446744073709551615',
  DEV_ORIGIN_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|(?:[a-z0-9-]+\.)*anydb\.local)(?::\d+)?$/i,
  corsApply = (req, res) => {
    const origin = req.headers.get('origin') || ''
    if (!DEV_ORIGIN_RE.test(origin)) return res
    const headers = new Headers(res.headers)
    headers.set('access-control-allow-origin', origin)
    headers.set('access-control-allow-credentials', 'true')
    headers.set('access-control-allow-methods', 'GET, POST, OPTIONS')
    headers.set('access-control-allow-headers', 'content-type, x-captcha-token')
    headers.set('access-control-expose-headers', 'x-captcha-token')
    headers.set('vary', 'Origin')
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers
    })
  }

export const envWithModMap = (env) => {
  const out = { MOD_MAP, MAIL_TPL }
  for (const key of [
    'PG',
    'PG_URL',
    'SITE_PG_URL',
    'S3_ENDPOINT',
    'S3_BUCKET',
    'S3_ACCESS_KEY',
    'S3_SECRET_KEY',
    'S3_REGION',
    'LOGO_ORIGIN',
    'SRV_API',
    'MAIL_TEST_TO',
    'MAIL_TEST_ALLOW_DOMAINS',
    'MAIL_ADMIN_UIDS',
    'MAIL_TEST_SITE',
    'MAIL_TEST_RATE_MAX',
    'MAIL_TEST_IP_RATE_MAX',
    'MAIL_TEST_RATE_WINDOW_MS',
    'MAIL_TEST_DEADLINE_MS',
    'SSLOPS_MASTER_KEY',
    'ANYDB_MASTER_KEY',
    'CF_SAAS_TOKEN',
    'CF_SAAS_ZONE_ID',
    'ANYDB_URL',
    'ANYDB_DEPLOY_TOKEN',
    'ANYDB_TENANT_TOKEN',
    'ANYDB_TENANT_ID',
    'ANYDB_DB_NAME',
    'ACME_DIRECTORY',
    'ACME_EMAIL'
  ]) {
    if (env && key in env) out[key] = env[key]
  }
  return out
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return corsApply(req, new Response(null, { status: 204 }))
    const url = new URL(req.url)
    if (req.method === 'GET' && url.pathname === '/health') {
      try {
        await using db = await open(env?.PG ?? env?.PG_URL ?? env?.SITE_PG_URL)
        const [query] = db,
          [[val]] = await query('SELECT $1::u64::text AS v', [U64_MAX], [['v', BigInt]]),
          text = String(val)
        return corsApply(
          req,
          new Response(text, {
            status: text === U64_MAX ? 200 : 503,
            headers: {
              'content-type': 'text/plain; charset=utf-8',
              'cache-control': 'no-store'
            }
          })
        )
      } catch {
        return corsApply(
          req,
          new Response('unavailable', {
            status: 503,
            headers: {
              'content-type': 'text/plain; charset=utf-8',
              'cache-control': 'no-store'
            }
          })
        )
      }
    }
    await using db = await open(env?.PG ?? env?.PG_URL ?? env?.SITE_PG_URL)
    const [query] = db,
      hit = MOD_MAP.has('site')
        ? await hostResolve(query, BASE_SCHEMA, req.headers.get('host') || url.hostname)
        : null
    if (hit && !hit[HOST_STATUS]) return corsApply(req, new Response(null, { status: 404 }))
    const schema = hit ? hit[HOST_SCHEMA] : BASE_SCHEMA,
      enabled_set = hit ? hit[HOST_MOD_SET] : null
    return corsApply(
      req,
      await routeDispatch(
        req,
        envWithModMap(env),
        query,
        schema,
        enabled_set,
        deviceResolve,
        uidResolve,
        captchaConsume,
        ipRead
      )
    )
  }
}
