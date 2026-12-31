import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import {
  DOH_CLOUDFLARE,
  DOH_GOOGLE,
  dohQuery,
  dohTxtReady,
  PROP_FETCH,
  PROP_INTERVAL_MS,
  PROP_NOW,
  PROP_RESOLVER_LI,
  PROP_SIGNAL,
  PROP_TIMEOUT_MS,
  PROP_TYPE,
  PROP_WAIT,
  waitPropagation
} from '../src/doh.js'
import {
  challengeOpen,
  deleteRecord,
  DNS_OPT_RETRY_BASE_MS,
  DNS_OPT_RETRY_MAX,
  DNS_OPT_RETRY_MAX_MS,
  DNS_OPT_WAIT,
  dnsRetryFetch,
  listRecords,
  readTxt,
  syncOwnedTxt,
  syncTxt,
  upsertRecord
} from '../src/driver.js'
import {
  DNS_REC_NAME,
  DNS_REC_RR,
  DNS_REC_TTL,
  DNS_REC_TYPE,
  DNS_REC_VALUE_LI,
  dnsFilterParse,
  dnsFqdnFromRr,
  dnsRecMake,
  dnsRrFromFqdn,
  dnsZoneMatch,
  FILTER_RR,
  FILTER_TYPE
} from '../src/record.js'
import {
  RR_ACME,
  RR_CF_CUSTOM_HOST,
  txtFqdn,
  txtOwnedDiff,
  txtSetMerge,
  txtUnquote
} from '../src/txt.js'

test('TXT helpers preserve foreign values, merge multi-value sets, and diff by owner tag', () => {
  expect(RR_ACME).toBe('_acme-challenge')
  expect(RR_CF_CUSTOM_HOST).toBe('_cf-custom-hostname')
  expect(txtFqdn('Example.COM.', RR_ACME)).toBe('_acme-challenge.example.com')
  expect(txtFqdn('Example.COM.', '@')).toBe('example.com')
  expect(txtUnquote('"abc"')).toBe('abc')
  expect(txtUnquote('"aaa" "bbb"')).toBe('aaabbb')

  expect(txtSetMerge(['"ext-1"'], ['tok-1'], [])).toEqual([true, ['"ext-1"', '"tok-1"']])
  expect(txtSetMerge(['"ext-1"', '"tok-1"'], ['tok-1'], [])).toEqual([
    false,
    ['"ext-1"', '"tok-1"']
  ])
  expect(txtSetMerge(['"ext-1"', '"tok-1"'], [], ['tok-1'])).toEqual([true, ['"ext-1"']])

  // Only owned records (`anydb:`) are dropped when stale; foreign records (`v=spf1` / other ACME) remain untouched.
  const [add_li, drop_li, next_li] = txtOwnedDiff(
    ['"external-token"', '"anydb:old-tok"', '"anydb:keep-tok"'],
    ['keep-tok', 'new-tok'],
    'anydb:'
  )
  expect(add_li).toEqual(['"anydb:new-tok"'])
  expect(drop_li).toEqual(['"anydb:old-tok"'])
  expect(next_li).toEqual(['"external-token"', '"anydb:keep-tok"', '"anydb:new-tok"'])
})

test('record helpers normalize tuples, filter options, and select longest matching zone', () => {
  const rec = dnsRecMake('WWW', 'txt', 'hello', 300, false, '', 'r1', 'www.example.com.')
  expect(rec[DNS_REC_NAME]).toBe('www.example.com')
  expect(rec[DNS_REC_RR]).toBe('www')
  expect(rec[DNS_REC_TYPE]).toBe('TXT')
  expect(rec[DNS_REC_VALUE_LI]).toEqual(['"hello"'])
  expect(rec[DNS_REC_TTL]).toBe(300)

  expect(dnsFqdnFromRr('_acme-challenge', 'Example.ORG.')).toBe('_acme-challenge.example.org')
  expect(dnsFqdnFromRr('@', 'Example.ORG.')).toBe('example.org')
  expect(dnsRrFromFqdn('a.b.example.org.', 'example.org')).toBe('a.b')
  expect(dnsRrFromFqdn('example.org.', 'example.org')).toBe('@')
  expect(
    dnsFilterParse([
      [FILTER_TYPE, 'TXT'],
      [FILTER_RR, '_acme-challenge']
    ])
  ).toEqual(['TXT', '_acme-challenge', ''])

  const zone_li = [
    ['z-root', 'example.org'],
    ['z-sub', 'sub.example.org'],
    ['z-other', 'other.org']
  ]
  expect(dnsZoneMatch('api.sub.example.org.', zone_li)).toEqual(['z-sub', 'sub.example.org'])
  expect(dnsZoneMatch('www.example.org', zone_li)).toEqual(['z-root', 'example.org'])
  expect(dnsZoneMatch('unknown.net', zone_li)).toBeNull()
})

test('DoH query and waitPropagation wait across resolvers and honor timeout/abort', async () => {
  let step = 0
  const fetch_impl = async (url) => {
      if (url.startsWith(DOH_GOOGLE)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            Answer: [
              { type: 16, data: '"tok-1"' },
              { type: 16, data: '"tok-2"' }
            ]
          })
        }
      }
      if (url.startsWith(DOH_CLOUDFLARE)) {
        step += 1
        return {
          ok: true,
          status: 200,
          json: async () => ({
            Answer:
              step >= 2
                ? [
                    { type: 16, data: '"tok-1"' },
                    { type: 16, data: '"tok-2"' }
                  ]
                : [{ type: 16, data: '"tok-1"' }]
          })
        }
      }
      return { ok: false, status: 500 }
    },
    waits = []
  let fake_now = 0
  expect(await dohQuery('_acme-challenge.example.org', 'TXT', DOH_GOOGLE, fetch_impl)).toEqual([
    'tok-1',
    'tok-2'
  ])
  expect(
    await dohTxtReady('_acme-challenge.example.org', ['tok-1', 'tok-2'], DOH_GOOGLE, fetch_impl)
  ).toBe(true)
  const ok = await waitPropagation(
    '_acme-challenge.example.org',
    ['tok-1', 'tok-2'],
    [
      [PROP_TYPE, 'TXT'],
      [PROP_TIMEOUT_MS, 5000],
      [PROP_INTERVAL_MS, 500],
      [PROP_RESOLVER_LI, [DOH_GOOGLE, DOH_CLOUDFLARE]],
      [PROP_FETCH, fetch_impl],
      [
        PROP_WAIT,
        async (ms) => {
          waits.push(ms)
          fake_now += ms
        }
      ],
      [PROP_NOW, () => fake_now]
    ]
  )
  expect(ok).toBe(true)
  expect(waits).toEqual([500])

  const timed_out = await waitPropagation(
    '_acme-challenge.example.org',
    ['missing'],
    [
      [PROP_TIMEOUT_MS, 1000],
      [PROP_INTERVAL_MS, 500],
      [PROP_RESOLVER_LI, [DOH_GOOGLE]],
      [PROP_FETCH, fetch_impl],
      [
        PROP_WAIT,
        async (ms) => {
          fake_now += ms
        }
      ],
      [PROP_NOW, () => fake_now]
    ]
  )
  expect(timed_out).toBe(false)

  const ac = new AbortController()
  ac.abort(Error('stopped'))
  await expect(
    waitPropagation('_acme-challenge.example.org', ['tok-1'], [[PROP_SIGNAL, ac.signal]])
  ).rejects.toThrow('stopped')
})

test('dnsRetryFetch cancels retried bodies, honors bounded Retry-After, skips POST retry, and driver dispatchers work', async () => {
  const wait_li = []
  let attempts = 0,
    cancelled = 0,
    terminal_cancelled = 0
  const res_ok = await dnsRetryFetch(async () => {
    attempts += 1
    if (attempts === 1)
      return {
        status: 429,
        ok: false,
        headers: { 'Retry-After': '1' },
        body: {
          cancel: async () => {
            cancelled += 1
          }
        }
      }
    if (attempts === 2)
      return {
        status: 503,
        ok: false,
        headers: new Headers({ 'Retry-After': '999' }),
        body: {
          cancel: async () => {
            cancelled += 1
          }
        }
      }
    return {
      status: 200,
      ok: true,
      body: {
        cancel: async () => {
          terminal_cancelled += 1
        }
      }
    }
  }, [
    [DNS_OPT_RETRY_MAX, 3],
    [DNS_OPT_RETRY_BASE_MS, 50],
    [DNS_OPT_RETRY_MAX_MS, 1500],
    [DNS_OPT_WAIT, async (ms) => wait_li.push(ms)]
  ])
  expect(res_ok.status).toBe(200)
  expect(wait_li).toEqual([1000, 1500])
  expect(cancelled).toBe(2)
  expect(terminal_cancelled).toBe(0)

  const date_wait_li = []
  let date_attempt = 0
  await dnsRetryFetch(async () => {
    date_attempt += 1
    if (date_attempt === 1)
      return {
        status: 429,
        ok: false,
        headers: { 'Retry-After': new Date(Date.now() + 900).toUTCString() }
      }
    return { status: 200, ok: true }
  }, [
    [DNS_OPT_RETRY_MAX, 1],
    [DNS_OPT_RETRY_BASE_MS, 50],
    [DNS_OPT_RETRY_MAX_MS, 2000],
    [DNS_OPT_WAIT, async (ms) => date_wait_li.push(ms)]
  ])
  expect(date_wait_li.length).toBe(1)
  expect(date_wait_li[0]).toBeGreaterThanOrEqual(50)
  expect(date_wait_li[0]).toBeLessThanOrEqual(2000)

  let post_calls = 0,
    post_cancelled = 0
  const res_post = await dnsRetryFetch(
    async () => {
      post_calls += 1
      return {
        status: 503,
        ok: false,
        body: {
          cancel: async () => {
            post_cancelled += 1
          }
        }
      }
    },
    [[DNS_OPT_RETRY_MAX, 3]],
    'POST'
  )
  expect(res_post.status).toBe(503)
  expect(post_calls).toBe(1)
  expect(post_cancelled).toBe(0)

  let post_err_calls = 0
  await expect(
    dnsRetryFetch(
      async () => {
        post_err_calls += 1
        throw Error('post network reset')
      },
      [[DNS_OPT_RETRY_MAX, 3]],
      'POST'
    )
  ).rejects.toThrow('post network reset')
  expect(post_err_calls).toBe(1)

  let four_xx_calls = 0
  const res_400 = await dnsRetryFetch(async () => {
    four_xx_calls += 1
    return { status: 400, ok: false }
  }, [[DNS_OPT_RETRY_MAX, 3]])
  expect(res_400.status).toBe(400)
  expect(four_xx_calls).toBe(1)

  let state = ['"foreign"', '"own:old"']
  const mock_drv = [
    async () => state,
    async (_d, _rr, add_li, drop_li) => {
      const [changed, next] = txtSetMerge(state, add_li, drop_li)
      state = next
      return changed
    },
    async () => [dnsRecMake('_acme-challenge', 'TXT', state, 60)],
    async () => ['rec-1', true],
    async () => true
  ]
  expect(await readTxt(mock_drv, 'example.org', '_acme-challenge')).toEqual([
    '"foreign"',
    '"own:old"'
  ])
  expect(await syncOwnedTxt(mock_drv, 'example.org', '_acme-challenge', ['new'], 'own:')).toEqual([
    true,
    ['"foreign"', '"own:new"']
  ])
  expect(await syncTxt(mock_drv, 'example.org', '_acme-challenge', [], ['"own:new"'])).toBe(true)
  expect(state).toEqual(['"foreign"'])
  expect((await listRecords(mock_drv, 'example.org')).length).toBe(1)
  expect(await upsertRecord(mock_drv, 'example.org', dnsRecMake('www', 'A', ['1.2.3.4']))).toEqual([
    'rec-1',
    true
  ])
  expect(await deleteRecord(mock_drv, 'example.org', 'rec-1')).toBe(true)
  const [cur, write] = await challengeOpen(mock_drv)('example.org', '_acme-challenge')
  expect(cur).toEqual(['"foreign"'])
  expect(await write(['"added"'], [])).toBe(true)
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
    input: 'virtual:dns-core-probe',
    platform: 'browser',
    plugins: [
      {
        name: 'probe',
        resolveId: (id) => (id === 'virtual:dns-core-probe' ? virtual_id : null),
        load: (id) =>
          id === virtual_id
            ? 'import { txtSetMerge } from "@anydb.run/dns/txt"; export default txtSetMerge\n'
            : null
      }
    ]
  })
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
    mods = Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
  expect(mods.some((p) => p.endsWith('/dns/core/src/txt.js'))).toBe(true)
  expect(mods.some((p) => p.endsWith('/dns/core/src/doh.js'))).toBe(false)
})
