import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import {
  challengeOpen,
  deleteRecord,
  DNS_OPT_FETCH,
  DNS_OPT_RETRY_BASE_MS,
  DNS_OPT_RETRY_MAX,
  DNS_OPT_WAIT,
  DNS_OPT_ZONE_ID,
  listRecords,
  readTxt,
  syncOwnedTxt,
  syncTxt,
  upsertRecord
} from '@anydb.run/dns/driver'
import {
  DNS_REC_ID,
  DNS_REC_NAME,
  DNS_REC_RR,
  DNS_REC_TTL,
  DNS_REC_TYPE,
  DNS_REC_VALUE_LI,
  dnsRecMake,
  FILTER_TYPE
} from '@anydb.run/dns/record'
import { RR_ACME, RR_CF_CUSTOM_HOST } from '@anydb.run/dns/txt'
import { cfReadTxt, cfSyncTxt } from '../src/challenge.js'
import { cfDnsDriver } from '../src/driver.js'
import { cfListRecords } from '../src/record.js'
import { cfZoneResolve } from '../src/zone.js'

const resJson = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  }),
  hdrOf = (headers, name) => headers.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1]

test('Cloudflare zone resolution matches longest root zone across paginated /zones and supports dual auth', async () => {
  const seen_auth = [],
    fetch_impl = async (url, init) => {
      seen_auth.push([
        hdrOf(init.headers, 'authorization'),
        hdrOf(init.headers, 'x-auth-email'),
        hdrOf(init.headers, 'x-auth-key')
      ])
      if (url.includes('/zones?per_page=50&page=1')) {
        const page1 = Array.from({ length: 49 }, (_, i) => ({
          id: 'z-other-' + i,
          name: 'other' + i + '.net'
        }))
        page1.push({ id: 'z-root', name: 'example.org' })
        return resJson({
          success: true,
          result: page1,
          result_info: { total_count: 51 }
        })
      }
      if (url.includes('/zones?per_page=50&page=2')) {
        return resJson({
          success: true,
          result: [{ id: 'z-sub', name: 'sub.example.org' }],
          result_info: { total_count: 51 }
        })
      }
      throw Error('unexpected url ' + url)
    }

  expect(
    await cfZoneResolve('cf-bearer-tok', 'api.sub.example.org.', [[DNS_OPT_FETCH, fetch_impl]])
  ).toEqual(['z-sub', 'sub.example.org'])
  expect(
    await cfZoneResolve(['user@example.org', 'global-key'], 'www.example.org', [
      [DNS_OPT_FETCH, fetch_impl]
    ])
  ).toEqual(['z-root', 'example.org'])

  expect(seen_auth[0]).toEqual(['Bearer cf-bearer-tok', undefined, undefined])
  expect(seen_auth[2]).toEqual([undefined, 'user@example.org', 'global-key'])
})

test('Cloudflare _acme-challenge and _cf-custom-hostname TXT preserve foreign records, stay idempotent, and delete only target rows', async () => {
  const call_li = []
  let next_id = 10,
    records = [
      {
        id: 'r1',
        name: '_acme-challenge.example.org',
        type: 'TXT',
        content: 'foreign-acme',
        ttl: 60
      },
      {
        id: 'r2',
        name: '_acme-challenge.example.org',
        type: 'TXT',
        content: 'anydb:old-tok',
        ttl: 60
      },
      {
        id: 'r3',
        name: '_cf-custom-hostname.app.example.org',
        type: 'TXT',
        content: 'cf-dcv-1',
        ttl: 60
      }
    ]
  const fetch_impl = async (url, init) => {
      const path = new URL(url).pathname + new URL(url).search,
        method = init.method ?? 'GET'
      call_li.push([method, path, init.body ? JSON.parse(init.body) : null])
      if (path.startsWith('/client/v4/zones?')) {
        return resJson({
          success: true,
          result: [{ id: 'z1', name: 'example.org' }],
          result_info: { total_count: 1 }
        })
      }
      if (method === 'GET' && path.includes('/dns_records?')) {
        const qs = new URL(url).searchParams,
          filter_name = qs.get('name'),
          filter_type = qs.get('type'),
          matched = records.filter(
            (r) =>
              (!filter_name || r.name === filter_name) && (!filter_type || r.type === filter_type)
          )
        return resJson({
          success: true,
          result: matched,
          result_info: { total_count: matched.length }
        })
      }
      if (method === 'DELETE') {
        const id = path.split('/').pop()
        records = records.filter((r) => r.id !== id)
        return resJson({ success: true, result: { id } })
      }
      if (method === 'POST') {
        const body = JSON.parse(init.body),
          row = { id: 'r' + ++next_id, ...body }
        records.push(row)
        return resJson({ success: true, result: row })
      }
      throw Error('unexpected ' + method + ' ' + path)
    },
    driver = cfDnsDriver('cf-tok', [[DNS_OPT_FETCH, fetch_impl]])

  expect(await readTxt(driver, 'example.org', RR_ACME)).toEqual([
    '"foreign-acme"',
    '"anydb:old-tok"'
  ])

  const [changed, after_owned] = await syncOwnedTxt(
    driver,
    'example.org',
    RR_ACME,
    ['new-tok'],
    'anydb:'
  )
  expect(changed).toBe(true)
  expect(after_owned).toEqual(['"foreign-acme"', '"anydb:new-tok"'])
  expect(records.some((r) => r.content === 'foreign-acme')).toBe(true)
  expect(records.some((r) => r.content === 'anydb:old-tok')).toBe(false)

  // Idempotent second sync makes zero write requests.
  const before_calls = call_li.length
  expect(await syncOwnedTxt(driver, 'example.org', RR_ACME, ['new-tok'], 'anydb:')).toEqual([
    false,
    ['"foreign-acme"', '"anydb:new-tok"']
  ])
  expect(call_li.slice(before_calls).every(([m]) => m === 'GET')).toBe(true)

  // _cf-custom-hostname challenge write and cleanup
  const [cf_existing, cf_write] = await challengeOpen(driver)('app.example.org', RR_CF_CUSTOM_HOST)
  expect(cf_existing).toEqual(['"cf-dcv-1"'])
  expect(await cf_write(['"cf-dcv-2"'], ['"cf-dcv-1"'])).toBe(true)
  expect(
    await cfReadTxt('cf-tok', 'app.example.org', RR_CF_CUSTOM_HOST, [[DNS_OPT_FETCH, fetch_impl]])
  ).toEqual(['"cf-dcv-2"'])
  expect(
    await cfSyncTxt(
      'cf-tok',
      'app.example.org',
      RR_CF_CUSTOM_HOST,
      [],
      ['"cf-dcv-2"'],
      [[DNS_OPT_FETCH, fetch_impl]]
    )
  ).toBe(true)
  expect(
    await cfReadTxt('cf-tok', 'app.example.org', RR_CF_CUSTOM_HOST, [[DNS_OPT_FETCH, fetch_impl]])
  ).toEqual([])
})

test('Cloudflare record CRUD, pagination, CNAME rejection, and 429/5xx retry work reliably', async () => {
  const waits = []
  let attempts = 0,
    rec_store = [
      { id: 'a1', name: 'www.example.org', type: 'A', content: '1.1.1.1', ttl: 120, proxied: true }
    ]
  const fetch_impl = async (url, init) => {
      const path = new URL(url).pathname + new URL(url).search,
        method = init.method ?? 'GET'
      attempts += 1
      if (attempts === 1) return resJson({ success: false, errors: [{ code: 1000 }] }, 429)
      if (attempts === 2) return resJson({ success: false, errors: [{ code: 500 }] }, 502)
      if (path.startsWith('/client/v4/zones?'))
        return resJson({
          success: true,
          result: [{ id: 'z1', name: 'example.org' }],
          result_info: { total_count: 1 }
        })
      if (method === 'GET' && path.includes('/dns_records?')) {
        const qs = new URL(url).searchParams,
          filter_type = qs.get('type'),
          matched = rec_store.filter((r) => !filter_type || r.type === filter_type)
        return resJson({
          success: true,
          result: matched,
          result_info: { total_count: matched.length }
        })
      }
      if (method === 'POST') {
        const body = JSON.parse(init.body),
          row = { id: 'r-' + (rec_store.length + 1), ...body }
        rec_store.push(row)
        return resJson({ success: true, result: row })
      }
      if (method === 'PUT') {
        const body = JSON.parse(init.body),
          id = path.split('/').pop()
        rec_store = rec_store.map((r) => (r.id === id ? { id, ...body } : r))
        return resJson({ success: true, result: { id, ...body } })
      }
      if (method === 'DELETE') {
        const id = path.split('/').pop()
        rec_store = rec_store.filter((r) => r.id !== id)
        return resJson({ success: true, result: { id } })
      }
      throw Error('unexpected ' + method + ' ' + path)
    },
    driver = cfDnsDriver('cf-tok', [
      [DNS_OPT_FETCH, fetch_impl],
      [DNS_OPT_RETRY_MAX, 3],
      [DNS_OPT_RETRY_BASE_MS, 25],
      [DNS_OPT_WAIT, async (ms) => waits.push(ms)]
    ]),
    listed = await listRecords(driver, 'example.org', [[FILTER_TYPE, 'A']])
  expect(listed.length).toBe(1)
  expect(listed[0][DNS_REC_ID]).toBe('a1')
  expect(listed[0][DNS_REC_RR]).toBe('www')
  expect(listed[0][DNS_REC_NAME]).toBe('www.example.org')
  expect(listed[0][DNS_REC_TYPE]).toBe('A')
  expect(listed[0][DNS_REC_VALUE_LI]).toEqual(['1.1.1.1'])
  expect(listed[0][DNS_REC_TTL]).toBe(120)
  expect(waits).toEqual([25, 50])

  // Idempotent upsert returns changed=false
  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('www', 'A', ['1.1.1.1'], 120, true))
  ).toEqual(['a1', false])
  // Adding a second multi-value A/MX record without ID creates a new record instead of overwriting
  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('www', 'A', ['9.9.9.9'], 120, false))
  ).toEqual(['r-2', true])
  expect(rec_store.map((r) => r.content)).toEqual(['1.1.1.1', '9.9.9.9'])
  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('@', 'MX', ['mx1.example.org'], 300))
  ).toEqual(['r-3', true])
  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('@', 'MX', ['mx2.example.org'], 300))
  ).toEqual(['r-4', true])
  expect(rec_store.filter((r) => r.type === 'MX').map((r) => r.content)).toEqual([
    'mx1.example.org',
    'mx2.example.org'
  ])
  // Explicit record ID updates existing record
  expect(
    await upsertRecord(
      driver,
      'example.org',
      dnsRecMake('www', 'A', ['2.2.2.2'], 120, true, '', 'a1')
    )
  ).toEqual(['a1', true])
  expect(rec_store[0].content).toBe('2.2.2.2')
  expect(await deleteRecord(driver, 'example.org', 'a1')).toBe(true)
  expect(rec_store.some((r) => r.id === 'a1')).toBe(false)

  // Non-idempotent POST does not retry on 503
  let post_attempts = 0
  await expect(
    upsertRecord(
      cfDnsDriver('cf-tok', [
        [
          DNS_OPT_FETCH,
          async (url, init) => {
            if (url.includes('/zones?'))
              return resJson({
                success: true,
                result: [{ id: 'z1', name: 'example.org' }],
                result_info: { total_count: 1 }
              })
            if (init.method === 'GET')
              return resJson({ success: true, result: [], result_info: { total_count: 0 } })
            if (init.method === 'POST') {
              post_attempts += 1
              return resJson({ success: false, errors: [{ code: 503 }] }, 503)
            }
            throw Error('unexpected ' + init.method)
          }
        ],
        [DNS_OPT_RETRY_MAX, 3]
      ]),
      'example.org',
      dnsRecMake('posttest', 'A', ['3.3.3.3'], 60)
    )
  ).rejects.toThrow('Cloudflare DNS POST failed (503)')
  expect(post_attempts).toBe(1)

  // Encodes special characters in zone_id and rec_id paths
  const encoded_urls = []
  await deleteRecord(
    cfDnsDriver('cf-tok', [
      [DNS_OPT_ZONE_ID, 'z/a?b'],
      [
        DNS_OPT_FETCH,
        async (url) => {
          encoded_urls.push(url)
          return resJson({ success: true, result: { id: 'r/1' } })
        }
      ]
    ]),
    'example.org',
    'r/1#x'
  )
  expect(encoded_urls[0]).toContain('/zones/z%2Fa%3Fb/dns_records/r%2F1%23x')

  // CNAME at challenge record rejects cleanly without retrying 4xx
  const cname_fetch = async (url) => {
    if (url.includes('/zones?'))
      return resJson({
        success: true,
        result: [{ id: 'z1', name: 'example.org' }],
        result_info: { total_count: 1 }
      })
    return resJson({
      success: true,
      result: [
        { id: 'c1', name: '_acme-challenge.example.org', type: 'CNAME', content: 'x.org', ttl: 60 }
      ],
      result_info: { total_count: 1 }
    })
  }
  await expect(
    syncTxt(cfDnsDriver('tok', [[DNS_OPT_FETCH, cname_fetch]]), 'example.org', RR_ACME, ['v'], [])
  ).rejects.toThrow('Ambiguous DNS challenge record')

  let auth_calls = 0
  await expect(
    cfListRecords(
      'bad',
      'example.org',
      [],
      [
        [
          DNS_OPT_FETCH,
          async () => {
            auth_calls += 1
            return resJson(
              { success: false, errors: [{ code: 10000, message: 'request is not authorized' }] },
              403
            )
          }
        ]
      ]
    )
  ).rejects.toThrow('Cloudflare DNS GET failed (403): 10000')
  expect(auth_calls).toBe(1)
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
    input: 'virtual:dns-cf-probe',
    platform: 'browser',
    plugins: [
      {
        name: 'probe',
        resolveId: (id) => (id === 'virtual:dns-cf-probe' ? virtual_id : null),
        load: (id) =>
          id === virtual_id
            ? 'import { cfDnsDriver } from "@anydb.run/dns-cloudflare/driver"; export default cfDnsDriver\n'
            : null
      }
    ]
  })
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
    mods = Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
  expect(mods.some((p) => p.endsWith('/dns/cloudflare/src/driver.js'))).toBe(true)
  expect(mods.some((p) => p.includes('/dns/aliyun/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/huawei/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/tencent/'))).toBe(false)
  expect(mods.some((p) => p.includes('/cloud/sign/src/acs3.js'))).toBe(false)
  expect(mods.some((p) => p.includes('/cloud/sign/src/huawei.js'))).toBe(false)
  expect(mods.some((p) => p.includes('/cloud/sign/src/tc3.js'))).toBe(false)
})
