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
  upsertRecord
} from '@anydb.run/dns/driver'
import {
  DNS_REC_ID,
  DNS_REC_TYPE,
  DNS_REC_VALUE_LI,
  dnsRecMake,
  FILTER_TYPE
} from '@anydb.run/dns/record'
import { RR_ACME } from '@anydb.run/dns/txt'
import { huaweiDnsOpen } from '../src/challenge.js'
import { hwZoneEnsure, hwZoneResolve } from '../src/client.js'
import { huaweiDnsDriver } from '../src/driver.js'

const response = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body)
})

test('Huawei DNS challenge reads, coexists with foreign TXT, updates idempotently, and deletes when empty', async () => {
  const writes = []
  let current = ['"foreign-spf"']
  const fetch_impl = async (url, init) => {
      const method = init.method
      if (url.includes('/v2/zones?name='))
        return response({ zones: [{ id: 'zone-1', name: 'example.org.' }] })
      if (method === 'GET' && url.includes('/recordsets'))
        return response({
          recordsets: current.length
            ? [
                {
                  id: 'rs-1',
                  name: '_acme-challenge.example.org.',
                  type: 'TXT',
                  status: 'ACTIVE',
                  records: current,
                  ttl: 60
                }
              ]
            : [],
          metadata: { total_count: current.length ? 1 : 0 }
        })
      if (method === 'DELETE') {
        writes.push(['DELETE', url])
        current = []
        return response({ id: 'rs-1' })
      }
      const body = JSON.parse(init.body)
      writes.push([method, body])
      current = body.records
      return response({ id: 'rs-1' })
    },
    driver = huaweiDnsDriver('ak', 'sk', [[DNS_OPT_FETCH, fetch_impl]])

  expect(await readTxt(driver, 'example.org', RR_ACME)).toEqual(['"foreign-spf"'])
  expect(await syncOwnedTxt(driver, 'example.org', RR_ACME, ['tok-1'], 'anydb:')).toEqual([
    true,
    ['"foreign-spf"', '"anydb:tok-1"']
  ])
  expect(writes[0][0]).toBe('PUT')
  expect(writes[0][1].records).toEqual(['"foreign-spf"', '"anydb:tok-1"'])

  // Idempotent second call makes zero writes
  expect(await syncOwnedTxt(driver, 'example.org', RR_ACME, ['tok-1'], 'anydb:')).toEqual([
    false,
    ['"foreign-spf"', '"anydb:tok-1"']
  ])
  expect(writes.length).toBe(1)

  // Drop only owned value -> keeps foreign value
  expect(await syncOwnedTxt(driver, 'example.org', RR_ACME, [], 'anydb:')).toEqual([
    true,
    ['"foreign-spf"']
  ])
  expect(current).toEqual(['"foreign-spf"'])

  // Legacy challengeOpen drops last value -> triggers DELETE
  const [existing, write] = await challengeOpen(driver)('example.org', RR_ACME)
  expect(existing).toEqual(['"foreign-spf"'])
  expect(await write([], ['"foreign-spf"'])).toBe(true)
  expect(writes[2][0]).toBe('DELETE')
})

test('Huawei DNS supports subdomain zone fallback, paginated record CRUD, zone ensure, and 429/5xx retry', async () => {
  const waits = []
  let attempts = 0,
    store = [
      { id: 'rs-a1', name: 'www.example.org.', type: 'A', ttl: 300, records: ['1.1.1.1'] },
      { id: 'rs-a2', name: 'api.example.org.', type: 'A', ttl: 300, records: ['2.2.2.2'] }
    ]
  const fetch_impl = async (url, init) => {
      const method = init.method
      attempts += 1
      if (attempts === 1) return response({ message: 'rate limited' }, 429)
      if (attempts === 2) return response({ message: 'unavailable' }, 503)
      if (url.includes('/v2/zones?name=sub.example.org.')) return response({ zones: [] })
      if (url.includes('/v2/zones?name=example.org.') || url.includes('/v2/zones?limit=500'))
        return response({ zones: [{ id: 'z1', name: 'example.org.' }] })
      if (url.includes('/v2/zones?name=new.example.org.')) return response({ zones: [] })
      if (method === 'POST' && url.endsWith('/v2/zones')) return response({ id: 'z-new' })
      if (method === 'GET' && url.includes('/recordsets?')) {
        const qs = new URL(url).searchParams,
          off = Number(qs.get('offset') ?? 0),
          filter_type = qs.get('type'),
          filter_name = qs.get('name'),
          filtered = store.filter(
            (r) =>
              (!filter_type || r.type === filter_type) && (!filter_name || r.name === filter_name)
          )
        return response({
          recordsets: filtered.slice(off, off + 1),
          metadata: { total_count: filtered.length }
        })
      }
      if (method === 'PUT') {
        const body = JSON.parse(init.body),
          id = url.split('/').pop()
        store = store.map((r) => (r.id === id ? { id, ...body } : r))
        return response({ id })
      }
      if (method === 'DELETE') {
        const id = url.split('/').pop()
        store = store.filter((r) => r.id !== id)
        return response({ id })
      }
      throw Error('unexpected ' + method + ' ' + url)
    },
    driver = huaweiDnsDriver('ak', 'sk', [
      [DNS_OPT_FETCH, fetch_impl],
      [DNS_OPT_RETRY_MAX, 3],
      [DNS_OPT_RETRY_BASE_MS, 20],
      [DNS_OPT_WAIT, async (ms) => waits.push(ms)]
    ]),
    listed = await listRecords(driver, 'sub.example.org', [[FILTER_TYPE, 'A']])
  expect(listed.length).toBe(2)
  expect(listed[0][DNS_REC_ID]).toBe('rs-a1')
  expect(listed[0][DNS_REC_TYPE]).toBe('A')
  expect(listed[0][DNS_REC_VALUE_LI]).toEqual(['1.1.1.1'])
  expect(waits).toEqual([20, 40])

  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('www', 'A', ['1.1.1.1'], 300))
  ).toEqual(['rs-a1', false])
  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('www', 'A', ['3.3.3.3'], 300))
  ).toEqual(['rs-a1', true])
  expect(store[0].records).toEqual(['3.3.3.3'])
  expect(await deleteRecord(driver, 'example.org', 'rs-a1')).toBe(true)
  expect(store.length).toBe(1)

  expect(await hwZoneEnsure('ak', 'sk', 'new.example.org', [[DNS_OPT_FETCH, fetch_impl]])).toEqual([
    'z-new',
    true
  ])

  // Zone fallback paginates past 500 zones and hits page 2; POST does not retry on 503
  const page1_zones = Array.from({ length: 500 }, (_, i) => ({
    id: 'z-' + i,
    name: 'other' + i + '.org.'
  }))
  expect(
    await hwZoneResolve('ak', 'sk', 'api.tail.example.org', [
      [
        DNS_OPT_FETCH,
        async (url) => {
          if (url.includes('search_mode=equal')) return response({ zones: [] })
          const qs = new URL(url).searchParams,
            off = Number(qs.get('offset') ?? 0)
          if (off === 0) return response({ zones: page1_zones, metadata: { total_count: 501 } })
          if (off === 500)
            return response({
              zones: [{ id: 'z-tail', name: 'tail.example.org.' }],
              metadata: { total_count: 501 }
            })
          throw Error('unexpected offset ' + off)
        }
      ]
    ])
  ).toEqual(['z-tail', 'tail.example.org'])

  let hw_post_calls = 0
  await expect(
    hwZoneEnsure('ak', 'sk', 'fail.example.org', [
      [
        DNS_OPT_FETCH,
        async (url, init) => {
          if (init.method === 'GET') return response({ zones: [] })
          if (init.method === 'POST') {
            hw_post_calls += 1
            return response({ message: 'unavailable' }, 503)
          }
          throw Error('unexpected ' + url)
        }
      ],
      [DNS_OPT_RETRY_MAX, 3]
    ])
  ).rejects.toThrow('Huawei DNS POST failed (503)')
  expect(hw_post_calls).toBe(1)

  // Encodes special characters in zone_id and rec_id paths
  const hw_encoded_urls = []
  await deleteRecord(
    huaweiDnsDriver('ak', 'sk', [
      [DNS_OPT_ZONE_ID, 'hz/1?x'],
      [
        DNS_OPT_FETCH,
        async (url) => {
          hw_encoded_urls.push(url)
          return response({ id: 'hr/2' })
        }
      ]
    ]),
    'example.org',
    'hr/2#y'
  )
  expect(hw_encoded_urls[0]).toContain('/v2/zones/hz%2F1%3Fx/recordsets/hr%2F2%23y')
})

test('Huawei DNS rejects ambiguous, pending, and non-default records and passes static/tree-shake checks', async () => {
  const txt_row = (overrides = {}) => ({
      id: 'rs-1',
      name: '_acme-challenge.example.org.',
      type: 'TXT',
      status: 'ACTIVE',
      records: ['"token"'],
      ttl: 60,
      ...overrides
    }),
    open_with = (recordsets, metadata = { total_count: recordsets.length }) =>
      huaweiDnsOpen('ak', 'sk', 'https://dns.myhuaweicloud.com', async (url, init) => {
        if (url.includes('/v2/zones?'))
          return response({ zones: [{ id: 'zone-1', name: 'example.org.' }] })
        if (init.method === 'GET' && url.includes('/recordsets'))
          return response({ recordsets, metadata })
        throw Error('unexpected ' + init.method + ' ' + url)
      })

  await expect(
    open_with([txt_row(), txt_row({ id: 'rs-2' })])('example.org', RR_ACME)
  ).rejects.toThrow('Ambiguous DNS challenge record')
  await expect(
    open_with([txt_row({ id: 'rs-3', type: 'CNAME' })])('example.org', RR_ACME)
  ).rejects.toThrow('Ambiguous DNS challenge record')
  await expect(open_with([txt_row({ weight: 2 })])('example.org', RR_ACME)).rejects.toThrow(
    'Ambiguous DNS challenge record'
  )
  await expect(open_with([txt_row({ status: 'PENDING' })])('example.org', RR_ACME)).rejects.toThrow(
    'Incomplete or pending DNS response'
  )
  await expect(open_with([txt_row()], { total_count: 2 })('example.org', RR_ACME)).rejects.toThrow(
    'Incomplete or pending DNS response'
  )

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
    input: 'virtual:dns-hw-probe',
    platform: 'browser',
    plugins: [
      {
        name: 'probe',
        resolveId: (id) => (id === 'virtual:dns-hw-probe' ? virtual_id : null),
        load: (id) =>
          id === virtual_id
            ? 'import { huaweiDnsDriver } from "@anydb.run/dns-huawei/driver"; export default huaweiDnsDriver\n'
            : null
      }
    ]
  })
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
    mods = Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
  expect(mods.some((p) => p.endsWith('/dns/huawei/src/driver.js'))).toBe(true)
  expect(mods.some((p) => p.includes('/dns/cloudflare/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/aliyun/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/tencent/'))).toBe(false)
})
