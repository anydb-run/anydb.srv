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
import { aliyunDnsOpen } from '../src/challenge.js'
import { ALIYUN_DNS_HOST, ALIYUN_DNS_VER } from '../src/client.js'
import { aliyunDnsDriver } from '../src/driver.js'

const response = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  }),
  actionOf = (init) => init.headers.find(([key]) => key.toLowerCase() === 'x-acs-action')?.[1],
  nonceOf = (init) =>
    init.headers.find(([key]) => key.toLowerCase() === 'x-acs-signature-nonce')?.[1],
  versionOf = (init) => init.headers.find(([key]) => key.toLowerCase() === 'x-acs-version')?.[1],
  paramsOf = (init) => Object.fromEntries(new URLSearchParams(init.body ?? '')),
  record = (overrides = {}) => ({
    RecordId: '1',
    RR: '_acme-challenge',
    Type: 'TXT',
    Value: '',
    TTL: 600,
    Status: 'ENABLE',
    Line: 'default',
    ...overrides
  })

test('Aliyun DNS challenge reads TXT, coexists with foreign values, updates idempotently, and deletes only dropped rows', async () => {
  const calls = [],
    signal = new AbortController().signal
  let rows = [
    record({ RecordId: '1', Value: 'foreign-token' }),
    record({ RecordId: '2', Value: 'anydb:old' })
  ]
  const fetch_impl = async (url, init) => {
      expect(url).toBe('https://' + ALIYUN_DNS_HOST + '/')
      expect(versionOf(init)).toBe(ALIYUN_DNS_VER)
      expect(init.signal).toBe(signal)
      const action = actionOf(init),
        params = paramsOf(init)
      calls.push([action, params])
      if (action === 'DescribeDomainRecords')
        return response({ TotalCount: rows.length, DomainRecords: { Record: rows } })
      if (action === 'AddDomainRecord') {
        rows = [
          ...rows,
          record({ RecordId: String(rows.length + 10), RR: params.RR, Value: params.Value })
        ]
        return response({ RecordId: String(rows.length + 9) })
      }
      if (action === 'DeleteDomainRecord') {
        rows = rows.filter((r) => r.RecordId !== params.RecordId)
        return response({})
      }
      throw Error('unexpected action ' + action)
    },
    driver = aliyunDnsDriver('ak', 'sk', [[DNS_OPT_FETCH, fetch_impl]])

  expect(await readTxt(driver, 'Example.ORG.', RR_ACME, signal)).toEqual([
    '"foreign-token"',
    '"anydb:old"'
  ])
  expect(await syncOwnedTxt(driver, 'Example.ORG.', RR_ACME, ['new'], 'anydb:', signal)).toEqual([
    true,
    ['"foreign-token"', '"anydb:new"']
  ])
  expect(rows.some((r) => r.Value === 'foreign-token')).toBe(true)
  expect(rows.some((r) => r.Value === 'anydb:old')).toBe(false)
  expect(rows.some((r) => r.Value === 'anydb:new')).toBe(true)

  // Idempotent second call makes zero writes
  const before = calls.length
  expect(await syncOwnedTxt(driver, 'example.org', RR_ACME, ['new'], 'anydb:', signal)).toEqual([
    false,
    ['"foreign-token"', '"anydb:new"']
  ])
  expect(calls.slice(before).map(([a]) => a)).toEqual(['DescribeDomainRecords'])

  // Tolerates DomainRecordDuplicate
  const dup_open = aliyunDnsOpen('ak', 'sk', ALIYUN_DNS_HOST, async (_u, init) => {
      if (actionOf(init) === 'DescribeDomainRecords')
        return response({ TotalCount: 0, DomainRecords: { Record: [] } })
      return response({ Code: 'DomainRecordDuplicate' }, 400)
    }),
    [, dup_write] = await dup_open('example.org', RR_ACME)
  expect(await dup_write(['"token"'], [])).toBe(false)
})

test('Aliyun DNS paginated record CRUD and 429/5xx retry work reliably', async () => {
  const waits = [],
    seen_nonces = []
  let attempts = 0,
    store = [record({ RecordId: 'a1', RR: 'www', Type: 'A', Value: '1.1.1.1', TTL: 300 })]
  const fetch_impl = async (_url, init) => {
      attempts += 1
      seen_nonces.push(nonceOf(init))
      if (attempts === 1) return response({ Code: 'Throttling' }, 429)
      if (attempts === 2) return response({ Code: 'ServiceUnavailable' }, 503)
      const action = actionOf(init),
        params = paramsOf(init)
      if (action === 'DescribeDomainRecords') {
        const filtered = store.filter(
          (r) =>
            (!params.RRKeyWord || r.RR === params.RRKeyWord) &&
            (!params.TypeKeyWord || r.Type === params.TypeKeyWord)
        )
        return response({ TotalCount: filtered.length, DomainRecords: { Record: filtered } })
      }
      if (action === 'AddDomainRecord') {
        const next_id = 'rec-' + (store.length + 1)
        store = [
          ...store,
          record({
            RecordId: next_id,
            RR: params.RR,
            Type: params.Type,
            Value: params.Value,
            TTL: Number(params.TTL)
          })
        ]
        return response({ RecordId: next_id })
      }
      if (action === 'UpdateDomainRecord') {
        store = store.map((r) =>
          r.RecordId === params.RecordId
            ? { ...r, Value: params.Value, TTL: Number(params.TTL) }
            : r
        )
        return response({ RecordId: params.RecordId })
      }
      if (action === 'DeleteDomainRecord') {
        store = store.filter((r) => r.RecordId !== params.RecordId)
        return response({})
      }
      throw Error('unexpected action ' + action)
    },
    driver = aliyunDnsDriver('ak', 'sk', [
      [DNS_OPT_FETCH, fetch_impl],
      [DNS_OPT_RETRY_MAX, 3],
      [DNS_OPT_RETRY_BASE_MS, 15],
      [DNS_OPT_WAIT, async (ms) => waits.push(ms)]
    ]),
    listed = await listRecords(driver, 'example.org', [[FILTER_TYPE, 'A']])
  expect(listed.length).toBe(1)
  expect(listed[0][DNS_REC_ID]).toBe('a1')
  expect(listed[0][DNS_REC_TYPE]).toBe('A')
  expect(listed[0][DNS_REC_VALUE_LI]).toEqual(['1.1.1.1'])
  expect(waits).toEqual([15, 30])
  expect(new Set(seen_nonces.slice(0, 3)).size).toBe(3)

  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('www', 'A', ['1.1.1.1'], 300))
  ).toEqual(['a1', false])
  // Adding a second multi-value A/MX record creates a new record instead of overwriting existing
  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('www', 'A', ['9.9.9.9'], 300))
  ).toEqual(['rec-2', true])
  expect(store.map((r) => r.Value)).toEqual(['1.1.1.1', '9.9.9.9'])
  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('@', 'MX', ['mx1.example.org'], 600))
  ).toEqual(['rec-3', true])
  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('@', 'MX', ['mx2.example.org'], 600))
  ).toEqual(['rec-4', true])
  expect(store.filter((r) => r.Type === 'MX').map((r) => r.Value)).toEqual([
    'mx1.example.org',
    'mx2.example.org'
  ])
  // Explicit record ID updates existing record
  expect(
    await upsertRecord(
      driver,
      'example.org',
      dnsRecMake('www', 'A', ['2.2.2.2'], 300, false, '', 'a1')
    )
  ).toEqual(['a1', true])
  expect(store[0].Value).toBe('2.2.2.2')
  expect(await deleteRecord(driver, 'example.org', 'a1')).toBe(true)
  expect(store.some((r) => r.RecordId === 'a1')).toBe(false)

  // Non-idempotent AddDomainRecord does not retry on 503
  let add_calls = 0
  await expect(
    upsertRecord(
      aliyunDnsDriver('ak', 'sk', [
        [
          DNS_OPT_FETCH,
          async (_u, init) => {
            if (actionOf(init) === 'DescribeDomainRecords')
              return response({ TotalCount: 0, DomainRecords: { Record: [] } })
            add_calls += 1
            return response({ Code: 'ServiceUnavailable' }, 503)
          }
        ],
        [DNS_OPT_RETRY_MAX, 3]
      ]),
      'example.org',
      dnsRecMake('addfail', 'A', ['3.3.3.3'], 300)
    )
  ).rejects.toThrow('Aliyun AddDomainRecord failed (503): ServiceUnavailable')
  expect(add_calls).toBe(1)

  const [cur] = await challengeOpen(driver)('example.org', RR_ACME)
  expect(cur).toEqual([])
})

test('Aliyun DNS rejects ambiguous, disabled, non-default, and incomplete pagination responses', async () => {
  const open_with = (rows, total = rows.length) =>
      aliyunDnsOpen('ak', 'sk', ALIYUN_DNS_HOST, async (_u, init) => {
        if (actionOf(init) === 'DescribeDomainRecords')
          return response({ TotalCount: total, DomainRecords: { Record: rows } })
        throw Error('unexpected action')
      }),
    run = (rows, total) => open_with(rows, total)('example.org', RR_ACME)

  await expect(run([record({ Type: 'CNAME', Value: 'target.example.net' })])).rejects.toThrow(
    'Ambiguous DNS challenge record'
  )
  await expect(run([record({ Status: 'DISABLE', Value: 'token' })])).rejects.toThrow(
    'Incomplete or pending DNS response'
  )
  await expect(run([record({ Line: 'telecom', Value: 'token' })])).rejects.toThrow(
    'Incomplete or pending DNS response'
  )
  await expect(run([record({ Value: 'token' })], 2)).rejects.toThrow(
    'Incomplete or pending DNS response'
  )

  const page_rows = (count, offset) =>
      Array.from({ length: count }, (_, idx) =>
        record({ RecordId: String(offset + idx), Value: 'token-' + (offset + idx) })
      ),
    paged_open = aliyunDnsOpen('ak', 'sk', ALIYUN_DNS_HOST, async (_u, init) => {
      const page = Number(paramsOf(init).PageNumber)
      return response({
        TotalCount: 150,
        DomainRecords: { Record: page === 1 ? page_rows(100, 0) : page_rows(50, 100) }
      })
    }),
    [existing] = await paged_open('example.org', RR_ACME)
  expect(existing.length).toBe(150)
})

test('source files have zero node: imports, class definitions, or barrel exports and tree-shake cleanly', async () => {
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
    input: 'virtual:dns-ali-probe',
    platform: 'browser',
    plugins: [
      {
        name: 'probe',
        resolveId: (id) => (id === 'virtual:dns-ali-probe' ? virtual_id : null),
        load: (id) =>
          id === virtual_id
            ? 'import { aliyunDnsDriver } from "@anydb.run/dns-aliyun/driver"; export default aliyunDnsDriver\n'
            : null
      }
    ]
  })
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
    mods = Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
  expect(mods.some((p) => p.endsWith('/dns/aliyun/src/driver.js'))).toBe(true)
  expect(mods.some((p) => p.includes('/dns/cloudflare/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/huawei/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/tencent/'))).toBe(false)
})
