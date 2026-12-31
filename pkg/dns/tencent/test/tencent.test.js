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
import { tencentDnsOpen } from '../src/challenge.js'
import { TENCENT_DNS_HOST, TENCENT_DNS_VER } from '../src/client.js'
import { tencentDnsDriver } from '../src/driver.js'

const resJson = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify({ Response: body })
  }),
  headerVal = (headers, name) => headers.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1]

test('Tencent DNS challenge coexists with foreign TXT, skips unchanged, adds/drops owned rows, and handles NoDataOfRecord', async () => {
  const call_li = []
  let rows = [
    { RecordId: 10, Name: 'www', Type: 'A', Line: '默认', Status: 'ENABLE', Value: '1.2.3.4' },
    {
      RecordId: 11,
      Name: '_acme-challenge',
      Type: 'TXT',
      Line: '默认',
      Status: 'ENABLE',
      Value: 'foreign'
    },
    {
      RecordId: 12,
      Name: '_acme-challenge',
      Type: 'TXT',
      Line: '默认',
      Status: 'ENABLE',
      Value: 'anydb:old'
    }
  ]
  const fetch_impl = async (url, init) => {
      expect(url).toBe('https://' + TENCENT_DNS_HOST + '/')
      expect(headerVal(init.headers, 'x-tc-version')).toBe(TENCENT_DNS_VER)
      expect(headerVal(init.headers, 'authorization')).toContain('TC3-HMAC-SHA256 Credential=sid/')
      const action = headerVal(init.headers, 'x-tc-action'),
        payload = JSON.parse(init.body)
      call_li.push([action, payload])
      if (action === 'DescribeRecordList') {
        return resJson({
          RecordCountInfo: { TotalCount: rows.length },
          RecordList: rows
        })
      }
      if (action === 'DeleteRecord') {
        rows = rows.filter((r) => r.RecordId !== payload.RecordId)
        return resJson({})
      }
      if (action === 'CreateRecord') {
        rows = [
          ...rows,
          {
            RecordId: rows.length + 20,
            Name: payload.SubDomain,
            Type: payload.RecordType,
            Line: payload.RecordLine,
            Status: 'ENABLE',
            Value: payload.Value
          }
        ]
        return resJson({ RecordId: rows.length + 19 })
      }
      throw Error('unexpected action ' + action)
    },
    driver = tencentDnsDriver('sid', 'skey', [[DNS_OPT_FETCH, fetch_impl]])

  expect(await readTxt(driver, 'Example.ORG.', RR_ACME)).toEqual(['"foreign"', '"anydb:old"'])
  expect(await syncOwnedTxt(driver, 'Example.ORG.', RR_ACME, ['new'], 'anydb:')).toEqual([
    true,
    ['"foreign"', '"anydb:new"']
  ])
  expect(rows.some((r) => r.Value === 'foreign')).toBe(true)
  expect(rows.some((r) => r.Value === 'anydb:old')).toBe(false)
  expect(rows.some((r) => r.Value === 'anydb:new')).toBe(true)

  // Idempotent second run issues only DescribeRecordList
  const before = call_li.length
  expect(await syncOwnedTxt(driver, 'example.org', RR_ACME, ['new'], 'anydb:')).toEqual([
    false,
    ['"foreign"', '"anydb:new"']
  ])
  expect(call_li.slice(before).map(([a]) => a)).toEqual(['DescribeRecordList'])

  // Empty NoDataOfRecord + RecordExist tolerance
  const empty_open = tencentDnsOpen('sid', 'skey', TENCENT_DNS_HOST, async (_u, init) => {
      if (headerVal(init.headers, 'x-tc-action') === 'DescribeRecordList')
        return resJson({ Error: { Code: 'ResourceNotFound.NoDataOfRecord' } })
      return resJson({ Error: { Code: 'FailedOperation.RecordExist' } })
    }),
    [empty_rows, write_empty] = await empty_open('example.org', RR_ACME)
  expect(empty_rows).toEqual([])
  expect(await write_empty(['"tok"'], [])).toBe(false)
})

test('Tencent DNS paginated record CRUD and 429/5xx retry work reliably', async () => {
  const waits = []
  let attempts = 0,
    store = [
      {
        RecordId: 101,
        Name: 'www',
        Type: 'A',
        Line: '默认',
        Status: 'ENABLE',
        Value: '1.1.1.1',
        TTL: 600
      }
    ]
  const fetch_impl = async (_u, init) => {
      attempts += 1
      if (attempts === 1) return resJson({}, 429)
      if (attempts === 2) return resJson({}, 502)
      const action = headerVal(init.headers, 'x-tc-action'),
        payload = JSON.parse(init.body)
      if (action === 'DescribeRecordList') {
        const filtered = store.filter((r) => !payload.Subdomain || r.Name === payload.Subdomain)
        return resJson({ RecordCountInfo: { TotalCount: filtered.length }, RecordList: filtered })
      }
      if (action === 'CreateRecord') {
        const next_id = 100 + store.length + 1
        store = [
          ...store,
          {
            RecordId: next_id,
            Name: payload.SubDomain,
            Type: payload.RecordType,
            Line: payload.RecordLine,
            Status: 'ENABLE',
            Value: payload.Value,
            TTL: payload.TTL
          }
        ]
        return resJson({ RecordId: next_id })
      }
      if (action === 'ModifyRecord') {
        store = store.map((r) =>
          r.RecordId === payload.RecordId ? { ...r, Value: payload.Value, TTL: payload.TTL } : r
        )
        return resJson({ RecordId: payload.RecordId })
      }
      if (action === 'DeleteRecord') {
        store = store.filter((r) => r.RecordId !== payload.RecordId)
        return resJson({})
      }
      throw Error('unexpected action ' + action)
    },
    driver = tencentDnsDriver('sid', 'skey', [
      [DNS_OPT_FETCH, fetch_impl],
      [DNS_OPT_RETRY_MAX, 3],
      [DNS_OPT_RETRY_BASE_MS, 10],
      [DNS_OPT_WAIT, async (ms) => waits.push(ms)]
    ]),
    listed = await listRecords(driver, 'example.org', [[FILTER_TYPE, 'A']])
  expect(listed.length).toBe(1)
  expect(listed[0][DNS_REC_ID]).toBe('101')
  expect(listed[0][DNS_REC_TYPE]).toBe('A')
  expect(listed[0][DNS_REC_VALUE_LI]).toEqual(['1.1.1.1'])
  expect(waits).toEqual([10, 20])

  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('www', 'A', ['1.1.1.1'], 600))
  ).toEqual(['101', false])
  // Adding a second multi-value A/MX record creates a new record instead of overwriting existing
  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('www', 'A', ['9.9.9.9'], 600))
  ).toEqual(['102', true])
  expect(store.map((r) => r.Value)).toEqual(['1.1.1.1', '9.9.9.9'])
  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('@', 'MX', ['mx1.example.org'], 600))
  ).toEqual(['103', true])
  expect(
    await upsertRecord(driver, 'example.org', dnsRecMake('@', 'MX', ['mx2.example.org'], 600))
  ).toEqual(['104', true])
  expect(store.filter((r) => r.Type === 'MX').map((r) => r.Value)).toEqual([
    'mx1.example.org',
    'mx2.example.org'
  ])
  // Explicit record ID updates existing record
  expect(
    await upsertRecord(
      driver,
      'example.org',
      dnsRecMake('www', 'A', ['2.2.2.2'], 600, false, '', '101')
    )
  ).toEqual(['101', true])
  expect(store[0].Value).toBe('2.2.2.2')
  expect(await deleteRecord(driver, 'example.org', '101')).toBe(true)
  expect(store.some((r) => r.RecordId === 101)).toBe(false)

  // Non-JSON HTML 502 error rejects cleanly with status=502
  let err_502 = null
  try {
    await listRecords(
      tencentDnsDriver('sid', 'skey', [
        [
          DNS_OPT_FETCH,
          async () => ({
            ok: false,
            status: 502,
            text: async () => '<html><body>502 Bad Gateway</body></html>'
          })
        ],
        [DNS_OPT_RETRY_MAX, 0]
      ]),
      'example.org'
    )
  } catch (err) {
    err_502 = err
  }
  expect(err_502?.message).toBe('Tencent DNS DescribeRecordList failed (502)')
  expect(err_502?.status).toBe(502)

  // Non-idempotent CreateRecord does not retry on 503
  let create_calls = 0
  await expect(
    upsertRecord(
      tencentDnsDriver('sid', 'skey', [
        [
          DNS_OPT_FETCH,
          async (_u, init) => {
            if (headerVal(init.headers, 'x-tc-action') === 'DescribeRecordList')
              return resJson({ Error: { Code: 'ResourceNotFound.NoDataOfRecord' } })
            create_calls += 1
            return resJson({}, 503)
          }
        ],
        [DNS_OPT_RETRY_MAX, 3]
      ]),
      'example.org',
      dnsRecMake('createfail', 'A', ['3.3.3.3'], 600)
    )
  ).rejects.toThrow('Tencent DNS CreateRecord failed (503)')
  expect(create_calls).toBe(1)

  expect((await challengeOpen(driver)('example.org', RR_ACME))[0]).toEqual([])
})

test('Tencent DNS rejects ambiguous, disabled, non-default line, and mid-pagination errors and passes static/tree-shake checks', async () => {
  const cases = [
    {
      RecordCountInfo: { TotalCount: 1 },
      RecordList: [
        {
          RecordId: 1,
          Name: '_acme-challenge',
          Type: 'CNAME',
          Line: '默认',
          Status: 'ENABLE',
          Value: 'x.'
        }
      ]
    },
    {
      RecordCountInfo: { TotalCount: 1 },
      RecordList: [
        {
          RecordId: 2,
          Name: '_acme-challenge',
          Type: 'TXT',
          Line: '默认',
          Status: 'DISABLE',
          Value: 't'
        }
      ]
    },
    {
      RecordCountInfo: { TotalCount: 1 },
      RecordList: [
        {
          RecordId: 3,
          Name: '_acme-challenge',
          Type: 'TXT',
          Line: '电信',
          Status: 'ENABLE',
          Value: 't'
        }
      ]
    },
    {
      RecordCountInfo: { TotalCount: 2 },
      RecordList: [
        {
          RecordId: 4,
          Name: '_acme-challenge',
          Type: 'TXT',
          Line: '默认',
          Status: 'ENABLE',
          Value: 't'
        }
      ]
    }
  ]
  for (const body of cases) {
    await expect(
      tencentDnsOpen('sid', 'skey', TENCENT_DNS_HOST, async () => resJson(body))(
        'example.org',
        RR_ACME
      )
    ).rejects.toThrow()
  }

  // Mid-pagination NoDataOfRecord rejects cleanly
  const page1 = Array.from({ length: 100 }, (_, i) => ({
      RecordId: i + 1,
      Name: 'other-' + i,
      Type: 'A',
      Line: '默认',
      Status: 'ENABLE',
      Value: '1.2.3.4'
    })),
    mid_fail = tencentDnsOpen('sid', 'skey', TENCENT_DNS_HOST, async (_u, init) => {
      const payload = JSON.parse(init.body)
      if (payload.Offset === 0)
        return resJson({ RecordCountInfo: { TotalCount: 101 }, RecordList: page1 })
      return resJson({ Error: { Code: 'ResourceNotFound.NoDataOfRecord' } })
    })
  await expect(mid_fail('example.org', RR_ACME)).rejects.toThrow()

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
    input: 'virtual:dns-tc-probe',
    platform: 'browser',
    plugins: [
      {
        name: 'probe',
        resolveId: (id) => (id === 'virtual:dns-tc-probe' ? virtual_id : null),
        load: (id) =>
          id === virtual_id
            ? 'import { tencentDnsDriver } from "@anydb.run/dns-tencent/driver"; export default tencentDnsDriver\n'
            : null
      }
    ]
  })
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
    mods = Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
  expect(mods.some((p) => p.endsWith('/dns/tencent/src/driver.js'))).toBe(true)
  expect(mods.some((p) => p.includes('/dns/cloudflare/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/aliyun/'))).toBe(false)
  expect(mods.some((p) => p.includes('/dns/huawei/'))).toBe(false)
})
