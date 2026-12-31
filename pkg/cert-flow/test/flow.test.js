import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import { alertTick } from '../src/alert.js'
import { cdnTick } from '../src/cdn.js'
import { cleanupTick } from '../src/cleanup.js'
import { dnsTick } from '../src/dns.js'
import { issueTick } from '../src/issue.js'
import { pushTick } from '../src/push.js'
import { saasTick } from '../src/saas.js'
import { domainView, saasView } from '../src/view.js'

const leaf = readFileSync(resolve(import.meta.dirname, '../../x509/test/fixture/leaf.pem'), 'utf8')

test('issue flow opens order, waits for DNS, prepares key, finalizes, and maps failure to backoff', async () => {
  const calls = [],
    dep_li = [
      async () => ['order-1', 'finalize-1', [['chal-1', 'token-1']]],
      async (name, values) => {
        calls.push(['ready', name, values])
        return true
      },
      async (urls) => calls.push(['trigger', urls]),
      async () => ['ready', 'finalize-1', 'cert-1'],
      async () => ['KEY-PEM', 'CSR-B64'],
      async () => ['valid', 'cert-1'],
      async () => leaf
    ],
    finish_calls = [],
    finish = async (min, results) => {
      finish_calls.push([min, results])
      const first = results[0]
      if (first?.[1] === 2) return [[String(first[0]), true]]
      return []
    },
    domains = [[1, 'example.org']],
    opened = await issueTick(
      100,
      [['job-1', '1', 0, null, null, false, null]],
      domains,
      dep_li,
      finish
    )
  expect(opened).toEqual([['job-1', 0, 'order-1', 'finalize-1', [['chal-1', 'token-1']]]])

  const waiting = await issueTick(
    101,
    [['job-1', '1', 1, 'order-1', 'finalize-1', false, [['chal-1', 'token-1']]]],
    domains,
    dep_li,
    finish
  )
  expect(waiting).toEqual([['job-1', 1]])
  expect(calls[0]).toEqual(['ready', '_acme-challenge.example.org', ['token-1']])
  expect(calls[1]).toEqual(['trigger', ['chal-1']])

  const prepared = await issueTick(
    102,
    [['job-1', '1', 2, 'order-1', 'finalize-1', false, null]],
    domains,
    dep_li,
    finish
  )
  expect(prepared).toEqual([['job-1', 2, 'KEY-PEM', 'CSR-B64']])
  expect(finish_calls.length).toBe(4)
  expect(finish_calls[3][1][0][1]).toBe(3)
  expect(finish_calls[3][1][0][2]).toBe(leaf)

  const fail_calls = [],
    got = await issueTick(
      100,
      [['job-2', '1', 0, null, null, false, null]],
      domains,
      [
        async () => {
          throw Error('acme down')
        }
      ],
      async (_m, res) => {
        fail_calls.push(res)
        return []
      }
    )
  expect(got).toEqual([['job-2', 9]])
  expect(fail_calls).toEqual([[['job-2', 9]]])
})

test('DNS, CDN, push, alert, cleanup, SaaS flows, and views work cleanly', async () => {
  const writes = [],
    finished = [],
    open_dns = async (_dom, _acc, _name, _rr, signal) => {
      expect(signal).toBeDefined()
      return [
        [],
        async (add, drop) => {
          writes.push([add, drop])
          return true
        }
      ]
    },
    own = async (_min, groups) => groups.map(([id]) => String(id)),
    finish = async (_min, results) => {
      finished.push(results)
      return []
    }
  await dnsTick(
    100,
    [['10', '1', 1, '20', 'example.org', '30', [['11', 'token', null, 130]]]],
    open_dns,
    own,
    finish
  )
  expect(writes).toEqual([[['"token"'], []]])
  expect(finished[0][0]).toEqual(['10', '20', 2, []])

  const cdn_results = []
  await cdnTick(
    1000,
    100,
    102,
    [
      ['9', '8', leaf, 'KEY'],
      ['10', '7', '', '']
    ],
    new Map([['8', ['example.org', async () => {}]]]),
    async (_m, _l, res) => cdn_results.push(res)
  )
  expect(cdn_results[0]).toEqual([
    ['9', 0],
    ['10', 2]
  ])

  const pushed = []
  await pushTick(
    [['1', '2', 1, '127.0.0.1:443', 'example.org', leaf, 'KEY']],
    async (...args) => pushed.push(args),
    async () => {},
    100,
    102
  )
  expect(pushed.length).toBe(1)

  const alerts = []
  await alertTick(
    [['1', 'cert.push', 'example.org', 5, 'exhausted', 5, 100]],
    async (id) => alerts.push(String(id)),
    async () => {},
    100,
    102
  )
  expect(alerts).toEqual(['1'])

  const failures = [],
    cleaned = await cleanupTick(
      1000,
      [
        [async () => [1, 0]],
        [
          async () => {
            throw Error('cleanup failed')
          }
        ]
      ],
      async (idx, err) => failures.push([idx, err.message])
    )
  expect(cleaned).toEqual([[0, [1, 0]], [1]])
  expect(failures).toEqual([[1, 'cleanup failed']])

  const saas_results = await saasTick(
    100,
    105,
    [
      ['1', 'example.org', 'a'.repeat(32), null, null],
      ['2', 'bad.example.org', 'b'.repeat(32), null, null]
    ],
    (domain) => async () => {
      if (domain === 'bad.example.org') throw Object.assign(Error('denied'), { status: 403 })
      return [
        [0, 0, 1],
        ['12345678-1234-1234-1234-123456789abc', 'active', 'active', 500, 600, null],
        'proof-value'
      ]
    },
    async () => {}
  )
  expect(saas_results[0]).toEqual([
    '1',
    0,
    '12345678123412341234123456789abc',
    2,
    4,
    500,
    600,
    null,
    'proof-value'
  ])
  expect(saas_results[1]).toEqual(['2', 403])

  expect(
    domainView(
      [
        {
          id: 1,
          domain: 'example.org',
          cloud: 'huawei',
          service: 'dns',
          expire_ts: 2880,
          update_ts: 100,
          state: null,
          next_ts: null,
          deadline: null,
          retry: 0,
          err: null,
          dns_li: [],
          cdn_li: [
            {
              id: 2,
              cloud: 'aliyun',
              service: 'cdn',
              job_id: null,
              next_ts: null,
              retry: 0,
              err: null
            }
          ]
        }
      ],
      1440
    )[0].days_left
  ).toBe(1)
  expect(
    saasView([
      {
        hostname: 'example.org',
        host_status: 2,
        ssl_status: 4,
        expire_ts: 500,
        check_ts: 100,
        next_ts: 600,
        retry: 0,
        err: null
      }
    ])[0]
  ).toEqual({
    hostname: 'example.org',
    host_status: 'active',
    ssl_status: 'active',
    expire_ts: 500,
    check_ts: 100,
    next_ts: 600,
    retry: 0,
    err: null
  })
})

test('source files have zero node:/SQL/class/barrel/hardcoded URLs and tree-shake cleanly', async () => {
  const src_dir = resolve(import.meta.dirname, '../src')
  for (const name of readdirSync(src_dir)) {
    const src = readFileSync(resolve(src_dir, name), 'utf8')
    expect(src).not.toMatch(/\bnode:/)
    expect(src).not.toMatch(/\bclass\s+[A-Za-z_$]/)
    expect(src).not.toMatch(/export\s+\*\s+from/)
    expect(src).not.toMatch(/export\s+\{[^}]*\}\s+from/)
    expect(src).not.toMatch(/https?:\/\//)
    expect(src).not.toMatch(/\bSELECT\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b/i)
  }

  const virtual_id = resolve(import.meta.dirname, '../probe.js')
  await using bundle = await rolldown({
    input: 'virtual:cert-flow-probe',
    platform: 'browser',
    plugins: [
      {
        name: 'probe',
        resolveId: (id) => (id === 'virtual:cert-flow-probe' ? virtual_id : null),
        load: (id) =>
          id === virtual_id
            ? 'import { alertTick } from "@anydb.run/cert-flow/alert"; export default alertTick\n'
            : null
      }
    ]
  })
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
    mods = Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
  expect(mods.some((p) => p.endsWith('/cert-flow/src/alert.js'))).toBe(true)
  expect(mods.some((p) => p.endsWith('/cert-flow/src/issue.js'))).toBe(false)
  expect(mods.some((p) => p.endsWith('/cert-flow/src/saas.js'))).toBe(false)
})
