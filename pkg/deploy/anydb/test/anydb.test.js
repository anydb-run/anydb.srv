import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import bundleMake, {
  BUNDLE_OPT_BUCKET_LI,
  BUNDLE_OPT_COMPAT_DATE,
  BUNDLE_OPT_CRON_LI,
  BUNDLE_OPT_ENV_VAR_LI,
  BUNDLE_OPT_SECRET_KEY_LI
} from '../bundle.js'
import deployAnydb, {
  ANYDB_OPT_BUNDLE_OPT,
  ANYDB_OPT_ENV,
  ANYDB_OPT_REQUEST,
  ANYDB_OPT_SECRET_LI,
  ANYDB_OPT_TOKEN,
  ANYDB_OPT_TRIGGER_LI
} from '../index.js'

test('bundleMake emits secret_key_li, bucket_li, cron_li, and compat_date while forbidding secrets in env_var_li', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anydb-bundle-'))
  try {
    writeFileSync(join(dir, 'worker.js'), 'export default { fetch: () => new Response("ok") }\n')
    const raw = await bundleMake(
        dir,
        '18446744073709551615',
        'main',
        'cert-deploy',
        false,
        '',
        '',
        [
          [BUNDLE_OPT_SECRET_KEY_LI, ['CF_TOKEN', 'ALIYUN_SK']],
          [BUNDLE_OPT_BUCKET_LI, [['ASSETS', 'cert/', true]]],
          [BUNDLE_OPT_CRON_LI, ['*/5 * * * *']],
          [BUNDLE_OPT_COMPAT_DATE, '2026-01-01'],
          [BUNDLE_OPT_ENV_VAR_LI, [['PUBLIC_ENV', 'prod']]]
        ]
      ),
      parsed = JSON.parse(raw)
    expect(raw).toContain('"tenant_id":18446744073709551615')
    expect(parsed.manifest.secret_key_li).toEqual(['CF_TOKEN', 'ALIYUN_SK'])
    expect(parsed.manifest.bucket_li).toEqual([
      { binding: 'ASSETS', prefix: 'cert/', read_only: true }
    ])
    expect(parsed.manifest.cron_li).toEqual(['*/5 * * * *'])
    expect(parsed.manifest.compat_date).toBe('2026-01-01')
    expect(parsed.manifest.env_var_li).toEqual([{ key: 'PUBLIC_ENV', value: 'prod' }])

    await expect(
      bundleMake(dir, '1', 'main', 'cert-deploy', false, '', '', [
        [BUNDLE_OPT_SECRET_KEY_LI, ['CF_TOKEN']],
        [BUNDLE_OPT_ENV_VAR_LI, [['CF_TOKEN', 'plaintext-leak']]]
      ])
    ).rejects.toThrow('Secret key must not be placed in env_var_li')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('deployAnydb enforces HTTPS/loopback, tenant token, secret sync, and idempotent trigger_rule sync', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anydb-deploy-'))
  try {
    writeFileSync(join(dir, 'worker.js'), 'export default { fetch: () => new Response("ok") }\n')
    const call_li = [],
      rule_store = [
        {
          rule_id: 7,
          source_prefix: 'sys/cert/existing.org',
          event_mask: 3,
          target_path: '/demo-anydb/deploy',
          engine_mask: 0,
          max_depth: 4,
          timeout_ms: 5000,
          max_attempts: 5,
          base_backoff_ms: 1000,
          enabled: true,
          is_alert_rule: false,
          scope: 0
        }
      ],
      mockFetch = async (url, init) => {
        const path = new URL(url).pathname + new URL(url).search,
          method = init.method ?? 'GET'
        call_li.push([method, path, init.headers, init.body ?? ''])
        if (method === 'GET' && path.startsWith('/api/v1/trigger/rule'))
          return new Response(JSON.stringify({ ok: true, rule_li: rule_store }), { status: 200 })
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
      res = await deployAnydb(dir, 'demo-anydb', 'https://api.example.com', [
        [
          ANYDB_OPT_ENV,
          {
            ANYDB_URL: 'http://127.0.0.1:8080',
            ANYDB_TENANT_ID: '18446744073709551615',
            ANYDB_DB_NAME: 'main'
          }
        ],
        [ANYDB_OPT_TOKEN, 'tenant-tok-1'],
        [ANYDB_OPT_REQUEST, mockFetch],
        [ANYDB_OPT_SECRET_LI, [['CF_API_TOKEN', 'super-secret-value']]],
        [
          ANYDB_OPT_TRIGGER_LI,
          [
            // Unchanged rule -> skipped
            ['sys/cert/existing.org', 3, '/deploy', 0, 4, 5000, 5, 1000, true, false, 0],
            // New rule -> created via POST /api/v1/trigger/rule
            ['sys/cert/new.org', 3, '/deploy']
          ]
        ],
        [ANYDB_OPT_BUNDLE_OPT, [[BUNDLE_OPT_COMPAT_DATE, '2026-01-01']]]
      ])

    expect(res).toEqual(['demo-anydb', '18446744073709551615', 'main'])
    expect(call_li.map(([m, p]) => [m, p])).toEqual([
      ['POST', '/api/v1/worker/deploy'],
      ['POST', '/api/v1/worker/secret'],
      ['GET', '/api/v1/trigger/rule?worker_name=demo-anydb'],
      ['POST', '/api/v1/trigger/rule']
    ])

    const deploy_body = call_li[0][3]
    expect(call_li[0][2].authorization).toBe('Bearer tenant-tok-1')
    expect(deploy_body).toContain('"tenant_id":18446744073709551615')
    expect(deploy_body).toContain('"secret_key_li":["CF_API_TOKEN"]')
    expect(deploy_body).not.toContain('super-secret-value')

    const secret_body = call_li[1][3]
    expect(call_li[1][2].authorization).toBe('Bearer tenant-tok-1')
    expect(secret_body).toContain('"tenant_id":18446744073709551615')
    expect(secret_body).toContain('"worker_name":"demo-anydb"')
    expect(secret_body).toContain('"secret_key":"CF_API_TOKEN"')
    expect(secret_body).toContain('"secret_value":"super-secret-value"')

    const rule_post = JSON.parse(call_li[3][3])
    expect(rule_post.source_prefix).toBe('sys/cert/new.org')
    expect(rule_post.target_path).toBe('/demo-anydb/deploy')

    // Rejects cross-worker trigger target_path
    await expect(
      deployAnydb(dir, 'demo-anydb', 'https://api.example.com', [
        [
          ANYDB_OPT_ENV,
          {
            ANYDB_URL: 'http://127.0.0.1:8080',
            ANYDB_TENANT_TOKEN: 'ttok',
            ANYDB_TENANT_ID: '1',
            ANYDB_DB_NAME: 'main'
          }
        ],
        [ANYDB_OPT_REQUEST, mockFetch],
        [ANYDB_OPT_TRIGGER_LI, [['sys/cert/', 1, '/other-worker/deploy']]]
      ])
    ).rejects.toThrow('Trigger rule target_path must stay inside worker namespace')

    // Rejects plain HTTP non-loopback URL
    await expect(
      deployAnydb(dir, 'bad', 'https://api.example.com', [
        [
          ANYDB_OPT_ENV,
          {
            ANYDB_URL: 'http://example.com',
            ANYDB_DEPLOY_TOKEN: 'dtok',
            ANYDB_TENANT_ID: '1',
            ANYDB_DB_NAME: 'main'
          }
        ],
        [ANYDB_OPT_REQUEST, mockFetch]
      ])
    ).rejects.toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
