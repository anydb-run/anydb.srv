import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import { cfDnsDriver } from '@anydb.run/dns-cloudflare/driver'
import { huaweiDnsDriver } from '@anydb.run/dns-huawei/driver'
import {
  DOH_GOOGLE,
  PROP_FETCH,
  PROP_INTERVAL_MS,
  PROP_NOW,
  PROP_RESOLVER_LI,
  PROP_TIMEOUT_MS,
  PROP_WAIT
} from '@anydb.run/dns/doh'
import { DNS_OPT_FETCH } from '@anydb.run/dns/driver'
import { MIN_PER_DAY } from '@anydb.run/x509/time'
import { cfZoneOpen } from '../src/api.js'
import { decode, HOST, SSL, uuidKey, uuidText } from '../src/code.js'
import {
  ensureHostnameWithDns,
  open as saasOpen,
  SAAS_ENSURE_ACTIVE,
  SAAS_ENSURE_CLEANED,
  SAAS_ENSURE_DOH_TIMEOUT,
  SAAS_ENSURE_PENDING,
  SAAS_ENSURE_ROW,
  SAAS_ENSURE_STATUS,
  SAAS_OPT_MAX_POLL,
  SAAS_OPT_POLL_MS,
  SAAS_OPT_PROP_OPT,
  SAAS_OPT_ROOT_DOMAIN,
  SAAS_OPT_WAIT
} from '../src/saas.js'

const hostnameRow = (overrides = {}) => ({
    id: '12345678-1234-1234-1234-123456789abc',
    hostname: 'example.org',
    status: 'active',
    ssl: {
      status: 'pending_validation',
      method: 'http',
      expires_on: '2027-01-01T00:00:00Z',
      validity_days: 90
    },
    ...overrides
  }),
  resJson = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body)
  })

test('Cloudflare code helpers encode/decode host/ssl statuses and UUID bytes', () => {
  expect(decode(HOST, 2)).toBe('active')
  expect(decode(SSL, 4)).toBe('active')
  const key = uuidKey('12345678-1234-1234-1234-123456789ABC')
  expect(key).toBe('12345678123412341234123456789abc')
  expect(uuidText(key)).toBe('12345678-1234-1234-1234-123456789abc')
  expect(() => uuidKey('bad')).toThrow('Invalid UUID')
})

test('Cloudflare SaaS provider creates custom hostname, refreshes daily, and guards quota/origin', async () => {
  const calls = [],
    zone = async (path, method, body) => {
      calls.push([path, method, body])
      if (path.startsWith('custom_hostnames?')) return []
      if (method === 'POST')
        return {
          id: '12345678-1234-1234-1234-123456789abc',
          status: 'pending',
          ssl: {
            status: 'pending_validation',
            method: 'http',
            expires_on: '2027-01-01T00:00:00Z',
            validity_days: 90
          },
          ownership_verification: {
            type: 'txt',
            name: '_cf-custom-hostname.example.org',
            value: 'proof-value'
          }
        }
      throw Error('unexpected call')
    },
    result = await saasOpen(zone)('example.org', 100, null, null)
  expect(result[0]).toEqual([1, 0, 0])
  expect(result[2]).toBe('proof-value')

  const row = hostnameRow({
      ssl: { status: 'validation_timed_out', method: 'http', validity_days: 90 }
    }),
    patches = [],
    patch_zone = async (path, method, body) => {
      if (path.startsWith('custom_hostnames?')) return [row]
      if (method === 'PATCH') {
        patches.push(body)
        return row
      }
      throw Error('unexpected')
    },
    sync = saasOpen(patch_zone)
  expect((await sync('example.org', 100, row.id, null))[1][5]).toBe(100)
  expect((await sync('example.org', 100 + MIN_PER_DAY - 1, row.id, 100))[0]).toEqual([0, 0, 1])
  expect((await sync('example.org', 100 + MIN_PER_DAY, row.id, 100))[1][5]).toBe(100 + MIN_PER_DAY)

  await expect(
    saasOpen(async () => [hostnameRow({ custom_origin_server: 'origin.example.net' })])(
      'example.org',
      100,
      null,
      null
    )
  ).rejects.toThrow('Preserving custom origin')
})

test('ensureHostnameWithDns integrates Cloudflare SaaS with Huawei DNS driver without touching foreign TXT', async () => {
  // Foreign TXT records on both _cf-custom-hostname and _acme-challenge must survive intact.
  const hw_records = new Map([
    ['_cf-custom-hostname.app.example.org.', ['"foreign-owner-txt"']],
    ['_acme-challenge.app.example.org.', ['"foreign-dcv-txt"']]
  ])
  let hw_polls = 0,
    cf_stage = 0,
    fake_now = 0
  const hw_fetch = async (url, init) => {
      const method = init.method ?? 'GET'
      if (url.includes('/v2/zones?name='))
        return resJson({ zones: [{ id: 'hw-z1', name: 'example.org.' }] })
      if (method === 'GET' && url.includes('/recordsets?')) {
        const target = new URL(url).searchParams.get('name'),
          vals = hw_records.get(target) ?? []
        return resJson({
          recordsets: vals.length
            ? [
                {
                  id: 'rs-' + target,
                  name: target,
                  type: 'TXT',
                  status: 'ACTIVE',
                  records: vals,
                  ttl: 60
                }
              ]
            : [],
          metadata: { total_count: vals.length ? 1 : 0 }
        })
      }
      if (method === 'PUT' || method === 'POST') {
        const body = JSON.parse(init.body)
        hw_records.set(body.name, body.records)
        return resJson({ id: 'rs-' + body.name })
      }
      throw Error('unexpected huawei ' + method + ' ' + url)
    },
    doh_fetch = async (url) => {
      const name = new URL(url).searchParams.get('name') + '.'
      hw_polls += 1
      const vals = hw_records.get(name) ?? []
      return resJson({
        Answer: vals.map((v) => ({ type: 16, data: v }))
      })
    },
    cf_fetch = async (url, init) => {
      const method = init.method ?? 'GET'
      if (method === 'GET' && url.includes('custom_hostnames?hostname=app.example.org')) {
        if (cf_stage === 0) return resJson({ success: true, result: [] })
        return resJson({
          success: true,
          result: [
            {
              id: 'ch-1',
              hostname: 'app.example.org',
              status: cf_stage >= 2 ? 'active' : 'pending',
              ssl: { status: cf_stage >= 2 ? 'active' : 'pending_validation', method: 'txt' }
            }
          ]
        })
      }
      if (method === 'GET' && url.includes('custom_hostnames?per_page=100'))
        return resJson({ success: true, result: [] })
      if (method === 'POST' && url.endsWith('/custom_hostnames')) {
        cf_stage = 1
        return resJson({
          success: true,
          result: {
            id: 'ch-1',
            hostname: 'app.example.org',
            status: 'pending',
            ownership_verification: {
              type: 'txt',
              name: '_cf-custom-hostname.app.example.org',
              value: 'cf-owner-proof'
            },
            ssl: {
              status: 'pending_validation',
              method: 'txt',
              validation_records: [
                { txt_name: '_acme-challenge.app.example.org', txt_value: 'cf-dcv-proof' }
              ]
            }
          }
        })
      }
      if (method === 'PATCH' && url.endsWith('/custom_hostnames/ch-1')) {
        cf_stage = 2
        return resJson({
          success: true,
          result: {
            id: 'ch-1',
            hostname: 'app.example.org',
            status: 'active',
            ssl: { status: 'active', method: 'txt' }
          }
        })
      }
      throw Error('unexpected cf ' + method + ' ' + url)
    },
    zone = cfZoneOpen('cf-token', 'cf-z1', cf_fetch),
    dns_driver = huaweiDnsDriver('hw-ak', 'hw-sk', [[DNS_OPT_FETCH, hw_fetch]]),
    res = await ensureHostnameWithDns(zone, dns_driver, 'app.example.org', [
      [SAAS_OPT_ROOT_DOMAIN, 'example.org'],
      [
        SAAS_OPT_PROP_OPT,
        [
          [PROP_RESOLVER_LI, [DOH_GOOGLE]],
          [PROP_FETCH, doh_fetch],
          [PROP_INTERVAL_MS, 10],
          [PROP_TIMEOUT_MS, 100],
          [PROP_WAIT, async (ms) => (fake_now += ms)],
          [PROP_NOW, () => fake_now]
        ]
      ],
      [SAAS_OPT_POLL_MS, 0]
    ])

  expect(res[SAAS_ENSURE_STATUS]).toBe(SAAS_ENSURE_ACTIVE)
  expect(res[SAAS_ENSURE_ROW].status).toBe('active')
  expect(res[SAAS_ENSURE_CLEANED]).toBe(2)
  expect(hw_polls).toBeGreaterThanOrEqual(2)
  // Both foreign TXT values survive cleanup while both CF challenge values are removed!
  expect(hw_records.get('_cf-custom-hostname.app.example.org.')).toEqual(['"foreign-owner-txt"'])
  expect(hw_records.get('_acme-challenge.app.example.org.')).toEqual(['"foreign-dcv-txt"'])
})

test('ensureHostnameWithDns works with Cloudflare DNS driver and handles DoH timeout / pending states', async () => {
  let next_id = 10,
    cf_records = [
      {
        id: 'f1',
        name: '_cf-custom-hostname.app.example.org',
        type: 'TXT',
        content: 'keep-foreign',
        ttl: 60
      }
    ]
  const cf_fetch = async (url, init) => {
      const method = init.method ?? 'GET',
        u = new URL(url)
      if (u.pathname.endsWith('/zones'))
        return resJson({
          success: true,
          result: [{ id: 'cf-z1', name: 'example.org' }],
          result_info: { total_count: 1 }
        })
      if (method === 'GET' && u.pathname.endsWith('/dns_records')) {
        const name = u.searchParams.get('name'),
          matched = cf_records.filter((r) => !name || r.name === name)
        return resJson({
          success: true,
          result: matched,
          result_info: { total_count: matched.length }
        })
      }
      if (method === 'POST' && u.pathname.endsWith('/dns_records')) {
        const body = JSON.parse(init.body),
          row = { id: 'r' + ++next_id, ...body }
        cf_records.push(row)
        return resJson({ success: true, result: row })
      }
      if (method === 'DELETE' && u.pathname.includes('/dns_records/')) {
        const id = u.pathname.split('/').pop()
        cf_records = cf_records.filter((r) => r.id !== id)
        return resJson({ success: true, result: { id } })
      }
      throw Error('unexpected dns ' + method + ' ' + url)
    },
    saas_zone = async (path, method) => {
      if (path.startsWith('custom_hostnames?'))
        return [
          {
            id: 'ch-2',
            hostname: 'app.example.org',
            status: 'pending',
            ownership_verification: {
              type: 'txt',
              name: '_cf-custom-hostname.app.example.org',
              value: 'cf-proof-2'
            },
            ssl: { status: 'pending_validation', method: 'txt' }
          }
        ]
      if (method === 'PATCH')
        return {
          id: 'ch-2',
          hostname: 'app.example.org',
          status: 'active',
          ssl: { status: 'active', method: 'txt' }
        }
      throw Error('unexpected saas ' + method + ' ' + path)
    },
    cf_dns = cfDnsDriver('cf-tok', [[DNS_OPT_FETCH, cf_fetch]])

  // DoH timeout path returns SAAS_ENSURE_DOH_TIMEOUT
  let t_now = 0
  const timeout_res = await ensureHostnameWithDns(saas_zone, cf_dns, 'app.example.org', [
    [SAAS_OPT_ROOT_DOMAIN, 'example.org'],
    [
      SAAS_OPT_PROP_OPT,
      [
        [PROP_RESOLVER_LI, [DOH_GOOGLE]],
        [PROP_FETCH, async () => resJson({ Answer: [] })],
        [PROP_TIMEOUT_MS, 20],
        [PROP_INTERVAL_MS, 10],
        [PROP_WAIT, async (ms) => (t_now += ms)],
        [PROP_NOW, () => t_now]
      ]
    ]
  ])
  expect(timeout_res[SAAS_ENSURE_STATUS]).toBe(SAAS_ENSURE_DOH_TIMEOUT)
  // Foreign TXT is still there plus our added proof
  expect(cf_records.map((r) => r.content)).toEqual(['keep-foreign', 'cf-proof-2'])

  // Once DoH succeeds and PATCH activates, only cf-proof-2 is cleaned up
  const ok_res = await ensureHostnameWithDns(saas_zone, cf_dns, 'app.example.org', [
    [SAAS_OPT_ROOT_DOMAIN, 'example.org'],
    [
      SAAS_OPT_PROP_OPT,
      [
        [PROP_RESOLVER_LI, [DOH_GOOGLE]],
        [PROP_FETCH, async () => resJson({ Answer: [{ type: 16, data: '"cf-proof-2"' }] })]
      ]
    ],
    [SAAS_OPT_POLL_MS, 0]
  ])
  expect(ok_res[SAAS_ENSURE_STATUS]).toBe(SAAS_ENSURE_ACTIVE)
  expect(cf_records.map((r) => r.content)).toEqual(['keep-foreign'])

  // Pending when max_poll exhausted
  const pending_zone = async (path, method) => {
      if (path.startsWith('custom_hostnames?'))
        return [
          {
            id: 'ch-3',
            hostname: 'p.example.org',
            status: 'pending',
            ssl: { status: 'pending_validation', method: 'txt' }
          }
        ]
      if (method === 'PATCH')
        return {
          id: 'ch-3',
          hostname: 'p.example.org',
          status: 'pending',
          ssl: { status: 'pending_validation', method: 'txt' }
        }
      throw Error('unexpected')
    },
    pend_res = await ensureHostnameWithDns(pending_zone, cf_dns, 'p.example.org', [
      [SAAS_OPT_MAX_POLL, 1],
      [SAAS_OPT_WAIT, async () => {}],
      [SAAS_OPT_POLL_MS, 1]
    ])
  expect(pend_res[SAAS_ENSURE_STATUS]).toBe(SAAS_ENSURE_PENDING)
})

test('source files have zero node: imports, class definitions, or barrel exports and tree-shake without other providers', async () => {
  const src_dir = resolve(import.meta.dirname, '../src')
  for (const name of readdirSync(src_dir)) {
    const src = readFileSync(resolve(src_dir, name), 'utf8')
    expect(src).not.toMatch(/\bnode:/)
    expect(src).not.toMatch(/\bclass\s+[A-Za-z_$]/)
    expect(src).not.toMatch(/export\s+\*\s+from/)
    expect(src).not.toMatch(/export\s+\{[^}]*\}\s+from/)
  }

  const virtual_id = resolve(import.meta.dirname, '../probe.js')
  await using bundle = await rolldown({
    input: 'virtual:cdn-cf-probe',
    platform: 'browser',
    plugins: [
      {
        name: 'probe',
        resolveId: (id) => (id === 'virtual:cdn-cf-probe' ? virtual_id : null),
        load: (id) =>
          id === virtual_id
            ? 'import { ensureHostnameWithDns } from "@anydb.run/cdn-cloudflare/saas"; export default ensureHostnameWithDns\n'
            : null
      }
    ]
  })
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
    mods = Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
  expect(mods.some((p) => p.endsWith('/cdn/cloudflare/src/saas.js'))).toBe(true)
  expect(mods.some((p) => p.includes('/cdn/aliyun/'))).toBe(false)
  expect(mods.some((p) => p.includes('/cdn/tencent/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/huawei/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/aliyun/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/tencent/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/cloudflare/'))).toBe(false)
})
