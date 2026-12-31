// Four built-in deployment Worker templates and one-click AnyDB Worker packaging/deploy.
import { schemaTable } from '@anydb.run/pg/schema'
import { evtRecord } from '@anydb.run/mod/evt/src/log.js'
import { BUNDLE_OPT_ENV_VAR_LI, BUNDLE_OPT_SECRET_KEY_LI } from '@anydb.run/deploy-anydb/client'
import { domainClean } from '@anydb.run/x509/domain'
import { ctrlWorkerDeploy } from './ctrl.js'

const WORKER_NAME_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/,
  hasNodeBuiltin = (script) => {
    const hits = script.match(/(?:from|import)\s*\(?\s*['"][^'"]+['"]/g) ?? []
    for (let i = 0; i < hits.length; ++i) {
      const q = hits[i].search(/['"]/),
        spec = hits[i].slice(q + 1, -1)
      if (spec.startsWith('node') && spec.charCodeAt(4) === 58) return true
    }
    return false
  },
  TPL_LI = [
    {
      id: 'tencent_cdn',
      name: 'Tencent Cloud CDN / EdgeOne',
      desc: 'Subscribe sys/cert/<domain>, fetch latest PEM from PG, and push to Tencent Cloud SSL / EdgeOne.',
      secret_key_li: ['TENCENT_SECRET_ID', 'TENCENT_SECRET_KEY'],
      default_trigger_prefix: 'sys/cert/',
      default_target_path: '/deploy',
      config_fields: ['TEO_ZONE_ID'],
      script: [
        "import { triggerApp, ack } from '@anydb.run/trigger/handler'",
        "import { CERT_EV_DOMAIN, CERT_EV_VERSION, certEventRead, certVersionOnce } from '@anydb.run/trigger/cert'",
        "import { teoCertSync } from '@anydb.run/cdn-tencent/teo'",
        'const seen = new Map()',
        'export default triggerApp([[',
        "  ['/deploy', 'sys/cert/'],",
        '  async (ev, env) => {',
        '    const meta = certEventRead(ev)',
        '    await certVersionOnce(seen, meta[CERT_EV_DOMAIN], meta[CERT_EV_VERSION], async () => {',
        "      if (env.TEO_ZONE_ID && typeof env.CERT_READ === 'function') {",
        '        const [cert_pem, key_pem] = await env.CERT_READ(meta[CERT_EV_DOMAIN])',
        '        await teoCertSync(env.TENCENT_SECRET_ID, env.TENCENT_SECRET_KEY, env.TEO_ZONE_ID, meta[CERT_EV_DOMAIN], cert_pem, key_pem)',
        '      }',
        '    })',
        '    return ack()',
        '  }',
        ']])',
        ''
      ].join('\n')
    },
    {
      id: 'aliyun_cdn',
      name: 'Aliyun CDN / ESA',
      desc: 'Subscribe sys/cert/<domain>, fetch latest PEM, and sync certificate to Aliyun CDN or ESA.',
      secret_key_li: ['ALIYUN_AK', 'ALIYUN_SK'],
      default_trigger_prefix: 'sys/cert/',
      default_target_path: '/deploy',
      config_fields: ['ALIYUN_MODE'],
      script: [
        "import { triggerApp, ack } from '@anydb.run/trigger/handler'",
        "import { CERT_EV_DOMAIN, CERT_EV_VERSION, certEventRead, certVersionOnce } from '@anydb.run/trigger/cert'",
        "import { cdnCertSync } from '@anydb.run/cdn-aliyun/cdn'",
        'const seen = new Map()',
        'export default triggerApp([[',
        "  ['/deploy', 'sys/cert/'],",
        '  async (ev, env) => {',
        '    const meta = certEventRead(ev)',
        '    await certVersionOnce(seen, meta[CERT_EV_DOMAIN], meta[CERT_EV_VERSION], async () => {',
        "      if (typeof env.CERT_READ === 'function') {",
        '        const [cert_pem, key_pem] = await env.CERT_READ(meta[CERT_EV_DOMAIN])',
        '        await cdnCertSync(env.ALIYUN_AK, env.ALIYUN_SK, meta[CERT_EV_DOMAIN], cert_pem, key_pem)',
        '      }',
        '    })',
        '    return ack()',
        '  }',
        ']])',
        ''
      ].join('\n')
    },
    {
      id: 'cloudflare_saas',
      name: 'Cloudflare SaaS Custom Hostname',
      desc: 'Subscribe sys/cert/<domain> and reconcile Cloudflare SaaS Custom Hostnames via DNS driver.',
      secret_key_li: ['CF_API_TOKEN'],
      default_trigger_prefix: 'sys/cert/',
      default_target_path: '/deploy',
      config_fields: ['CF_ZONE_ID'],
      script: [
        "import { triggerApp, ack } from '@anydb.run/trigger/handler'",
        "import { CERT_EV_DOMAIN, CERT_EV_VERSION, certEventRead, certVersionOnce } from '@anydb.run/trigger/cert'",
        "import { cfApiCall } from '@anydb.run/dns-cloudflare/zone'",
        "import { cfDnsDriver } from '@anydb.run/dns-cloudflare/driver'",
        "import { ensureHostnameWithDns } from '@anydb.run/cdn-cloudflare/saas'",
        'const seen = new Map()',
        'export default triggerApp([[',
        "  ['/deploy', 'sys/cert/'],",
        '  async (ev, env) => {',
        '    const meta = certEventRead(ev)',
        '    await certVersionOnce(seen, meta[CERT_EV_DOMAIN], meta[CERT_EV_VERSION], async () => {',
        '      if (env.CF_ZONE_ID) {',
        "        const zone = (p, m = 'GET', b) => cfApiCall(env.CF_API_TOKEN, '/zones/' + env.CF_ZONE_ID + '/' + p, m, b).then((d) => d.result)",
        '        await ensureHostnameWithDns(zone, cfDnsDriver(env.CF_API_TOKEN), meta[CERT_EV_DOMAIN])',
        '      }',
        '    })',
        '    return ack()',
        '  }',
        ']])',
        ''
      ].join('\n')
    },
    {
      id: 'webhook',
      name: 'Custom Signed Webhook',
      desc: 'Forward cert.* metadata events (without plaintext private keys) to an HTTPS webhook with HMAC-SHA256 signature.',
      secret_key_li: ['WEBHOOK_SECRET'],
      default_trigger_prefix: 'sys/cert/',
      default_target_path: '/deploy',
      config_fields: ['WEBHOOK_URL'],
      script: [
        "import { triggerApp, ack, retry } from '@anydb.run/trigger/handler'",
        "import { certEventRead } from '@anydb.run/trigger/cert'",
        'export default triggerApp([[',
        "  ['/deploy', 'sys/cert/'],",
        '  async (ev, env) => {',
        '    const meta = certEventRead(ev)',
        "    if (!env.WEBHOOK_URL) return retry('MISSING_WEBHOOK_URL', 'WEBHOOK_URL is required')",
        '    const body = JSON.stringify({ event_kind: meta[0], domain: meta[2], cert_version: meta[3], fingerprint_sha256: meta[4], not_after_ms: meta[5] })',
        '    const res = await fetch(env.WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json", "x-sslops-secret": env.WEBHOOK_SECRET || "" }, body })',
        "    if (!res.ok) return retry('WEBHOOK_HTTP_' + res.status, 'Webhook returned ' + res.status)",
        '    return ack()',
        '  }',
        ']])',
        ''
      ].join('\n')
    }
  ],
  TPL_MAP = new Map(TPL_LI.map((item) => [item.id, item])),
  nowSec = () => Math.floor(Date.now() / 1000),
  workerTplRender = (tpl_id, custom_script = '', env_vars = {}) => {
    const tpl = TPL_MAP.get(String(tpl_id ?? '').trim())
    if (!tpl) throw Error('Unknown worker template: ' + tpl_id)
    const script = String(custom_script ?? '').trim() || tpl.script
    if (hasNodeBuiltin(script)) throw Error('Worker script must not import Node builtin modules')
    const env_var_li = []
    if (env_vars && typeof env_vars === 'object') {
      for (const [k, v] of Object.entries(env_vars)) {
        const key = String(k ?? '').trim()
        if (!key) continue
        env_var_li.push([key, String(v ?? '')])
      }
    }
    return [tpl, script, env_var_li]
  }

export const uidAssert = (uid) => {
    let uid_big = 0n
    try {
      uid_big = BigInt(uid ?? 0)
    } catch {
      uid_big = 0n
    }
    if (uid_big <= 0n) throw Error('Unauthorized')
    return uid_big
  },
  ctrlItemWorkerName = (item) => {
    const direct = String(item?.worker_name ?? '').trim()
    if (direct) return direct
    const target = String(item?.target_path ?? '').trim()
    if (target.startsWith('/')) {
      const seg = target.slice(1).split('/')[0]
      if (seg) return seg
    }
    return ''
  },
  workerOwnedSet = async (query, schema, uid) => {
    uidAssert(uid)
    const rows = await query(
      'SELECT worker_name FROM ' + schemaTable(schema, 'ssl_worker') + ' WHERE uid = $1::u64',
      [uid]
    )
    return new Set(rows.map(([name]) => String(name ?? '').trim()).filter(Boolean))
  },
  workerOwnedAssert = async (query, schema, uid, worker_name) => {
    uidAssert(uid)
    const name = String(worker_name ?? '').trim()
    if (!name) throw Error('Missing worker_name')
    const [row] = await query(
      'SELECT 1 FROM ' +
        schemaTable(schema, 'ssl_worker') +
        ' WHERE worker_name = $1 AND uid = $2::u64 LIMIT 1',
      [name, uid]
    )
    if (!row) throw Error('Worker not found or forbidden')
    return name
  },
  triggerPrefixCertAssert = async (query, schema, uid, raw_prefix) => {
    uidAssert(uid)
    const prefix = String(raw_prefix ?? 'sys/cert/').trim()
    if (!prefix.startsWith('sys/cert/'))
      throw Error('Trigger source_prefix must start with sys/cert/')
    const tail = prefix.slice('sys/cert/'.length).replace(/\/+$/, '')
    if (!tail) return prefix
    const clean_domain = domainClean(tail)
    if (!clean_domain || !clean_domain.includes('.')) throw Error('Invalid domain name')
    const [cert_hit] = await query(
      'SELECT 1 FROM ' +
        schemaTable(schema, 'ssl_cert') +
        ' WHERE uid = $1::u64 AND domain = $2 LIMIT 1',
      [uid, clean_domain]
    )
    if (!cert_hit) throw Error('Certificate record not found')
    return prefix
  },
  workerTplList = () => TPL_LI,
  workerList = async (query, schema, uid) => {
    const rows = await query(
      'SELECT id::text AS id, worker_name, tpl_id, secret_keys, trigger_prefix, target_path, last_deploy_at::text AS last_deploy_at, status, last_err, updated_at::text AS updated_at FROM ' +
        schemaTable(schema, 'ssl_worker_list') +
        '($1::u64)',
      [uid],
      [
        ['id', BigInt],
        ['last_deploy_at', BigInt],
        ['updated_at', BigInt]
      ]
    )
    return rows.map(
      ([
        id,
        worker_name,
        tpl_id,
        secret_keys,
        trigger_prefix,
        target_path,
        last_deploy_at,
        status,
        last_err,
        updated_at
      ]) => [
        String(id),
        worker_name,
        tpl_id,
        JSON.parse(secret_keys || '[]'),
        trigger_prefix,
        target_path,
        String(last_deploy_at),
        status,
        last_err,
        String(updated_at)
      ]
    )
  },
  workerTplDeploy = async (query, schema, env, uid, env_id, input) => {
    uidAssert(uid)
    const worker_name = String(input?.worker_name ?? '').trim(),
      tpl_id = String(input?.tpl_id ?? '').trim(),
      trigger_prefix = String(input?.trigger_prefix ?? 'sys/cert/').trim() || 'sys/cert/',
      target_path = String(input?.target_path ?? '/deploy').trim() || '/deploy',
      raw_secrets = input?.secrets && typeof input.secrets === 'object' ? input.secrets : {},
      secret_li = Object.entries(raw_secrets)
        .map(([k, v]) => [String(k).trim(), String(v ?? '')])
        .filter(([k]) => Boolean(k))
    if (!WORKER_NAME_RE.test(worker_name)) throw Error('Invalid worker_name: ' + worker_name)
    const [other_owner] = await query(
      'SELECT 1 FROM ' +
        schemaTable(schema, 'ssl_worker') +
        ' WHERE worker_name = $1 AND uid <> $2::u64 LIMIT 1',
      [worker_name, uid]
    )
    if (other_owner) throw Error('Worker is owned by another user')
    await triggerPrefixCertAssert(query, schema, uid, trigger_prefix)
    const [tpl, script, env_var_li] = workerTplRender(tpl_id, input?.script, input?.env_vars),
      secret_keys = [...new Set([...tpl.secret_key_li, ...secret_li.map(([k]) => k)])],
      bundle_opt = [[BUNDLE_OPT_SECRET_KEY_LI, secret_keys]],
      now = nowSec(),
      trigger_li = [[trigger_prefix, Number(input?.event_mask ?? 0), target_path]]
    if (env_var_li.length) bundle_opt.push([BUNDLE_OPT_ENV_VAR_LI, env_var_li])
    await ctrlWorkerDeploy(
      env,
      worker_name,
      script,
      secret_li,
      trigger_li,
      bundle_opt,
      Boolean(input?.read_only)
    )
    const evt_id = await evtRecord(query, schema, 'sslops.ssl_worker.save', uid, env_id, {
        worker_name,
        tpl_id,
        secret_keys,
        trigger_prefix,
        target_path
      }),
      [[id]] = await query(
        'SELECT ' +
          schemaTable(schema, 'ssl_worker_save') +
          '($1::u64, $2, $3, $4, $5, $6, $7, $8, $9::u64, $10::u64)::text AS id',
        [
          uid,
          worker_name,
          tpl_id,
          JSON.stringify(secret_keys),
          trigger_prefix,
          target_path,
          'deployed',
          '',
          now,
          evt_id
        ],
        [['id', BigInt]]
      )
    return [String(id), worker_name, tpl_id, secret_keys, trigger_prefix, target_path, 'deployed']
  },
  workerRm = async (query, schema, uid, env_id, worker_id) => {
    const evt_id = await evtRecord(query, schema, 'sslops.ssl_worker.rm', uid, env_id, {
        worker_id: String(worker_id)
      }),
      [[ok]] = await query(
        'SELECT ' + schemaTable(schema, 'ssl_worker_rm') + '($1::u64, $2::u64, $3::u64)',
        [worker_id, uid, evt_id]
      )
    return Boolean(ok)
  }
