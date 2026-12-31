import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import {
  CERT_EV_DOMAIN,
  CERT_EV_FINGERPRINT,
  CERT_EV_KIND,
  CERT_EV_NOT_AFTER_MS,
  CERT_EV_SOURCE_PATH,
  CERT_EV_TENANT_ID,
  CERT_EV_VERSION,
  CERT_EVT_FAILED,
  CERT_EVT_ISSUED,
  CERT_EVT_RENEWED,
  CERT_ONCE_APPLIED,
  CERT_ONCE_RESULT,
  certEventRead,
  certVersionOnce
} from '../src/cert.js'
import {
  EV_SOURCE_PATH,
  EV_SUB_PATH,
  EV_TS_MS,
  eventMeta,
  eventPayloadParse,
  routeDispatch
} from '../src/envelope.js'
import {
  FIXTURE_SOURCE,
  FIXTURE_SUB_PATH,
  FIXTURE_TS_MS,
  invokeTrigger,
  mockCertEvent,
  mockEnv,
  mockTriggerEvent
} from '../src/fixture.js'
import {
  ack,
  reject,
  retry,
  STATUS_ACK,
  STATUS_REJECT,
  STATUS_RETRY,
  triggerApp,
  triggerWrap
} from '../src/handler.js'

const FP = 'a'.repeat(64)

test('envelope parser and routeDispatch match sub-paths and source prefixes cleanly', async () => {
  const seen = [],
    ev1 = mockTriggerEvent('put', new TextEncoder().encode('{"k":1}'), [
      [FIXTURE_SUB_PATH, '/my-worker/deploy'],
      [FIXTURE_SOURCE, 'sys/cert/example.org'],
      [FIXTURE_TS_MS, 1700000000000]
    ]),
    meta = eventMeta(ev1)
  expect(meta[EV_SUB_PATH]).toBe('/my-worker/deploy')
  expect(meta[EV_SOURCE_PATH]).toBe('sys/cert/example.org')
  expect(meta[EV_TS_MS]).toBe(1700000000000)
  expect(eventPayloadParse(ev1)).toEqual({ k: 1 })

  const dispatch = routeDispatch([
    ['/deploy', (_ev, _env, m) => seen.push(['deploy', m[EV_SUB_PATH]])],
    [['/alert/*', 'sys/cert/', ''], () => seen.push(['alert'])]
  ])
  await dispatch(ev1, {})
  await dispatch(
    mockTriggerEvent('cert.failed', {}, [
      [FIXTURE_SUB_PATH, '/alert/ops'],
      [FIXTURE_SOURCE, 'sys/cert/example.org']
    ]),
    {}
  )
  expect(seen).toEqual([['deploy', '/my-worker/deploy'], ['alert']])

  await expect(
    dispatch(mockTriggerEvent('x', null, [[FIXTURE_SUB_PATH, '/unknown']]), {})
  ).rejects.toThrow('Unhandled trigger route: /unknown')
})

test('certEventRead validates cert.* events, forbids plaintext private keys, and certVersionOnce deduplicates', async () => {
  const ev = mockCertEvent(CERT_EVT_RENEWED, '42', 'Example.ORG.', 7, FP, 1900000000000, [
      [FIXTURE_SUB_PATH, '/deploy']
    ]),
    parsed = certEventRead(ev)
  expect(parsed[CERT_EV_KIND]).toBe(CERT_EVT_RENEWED)
  expect(parsed[CERT_EV_TENANT_ID]).toBe('42')
  expect(parsed[CERT_EV_DOMAIN]).toBe('example.org')
  expect(parsed[CERT_EV_VERSION]).toBe(7)
  expect(parsed[CERT_EV_FINGERPRINT]).toBe(FP)
  expect(parsed[CERT_EV_NOT_AFTER_MS]).toBe(1900000000000)
  expect(parsed[CERT_EV_SOURCE_PATH]).toBe('sys/cert/example.org')

  // Reject plaintext private key field or PEM material
  const bad_field = mockTriggerEvent(
    CERT_EVT_ISSUED,
    {
      tenant_id: '1',
      domain: 'a.com',
      cert_version: 1,
      fingerprint_sha256: FP,
      private_key: 'leak'
    },
    [[FIXTURE_SOURCE, 'sys/cert/a.com']]
  )
  expect(() => certEventRead(bad_field)).toThrow('Forbidden plaintext private key field')

  const bad_pem = mockTriggerEvent(
    CERT_EVT_ISSUED,
    {
      tenant_id: '1',
      domain: 'a.com',
      cert_version: 1,
      fingerprint_sha256: FP,
      memo: '-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----'
    },
    [[FIXTURE_SOURCE, 'sys/cert/a.com']]
  )
  expect(() => certEventRead(bad_pem)).toThrow('Forbidden plaintext private key material')

  // cert.failed without fingerprint is allowed
  const fail_ev = mockCertEvent(CERT_EVT_FAILED, '9', 'b.org', 3, '', 0)
  expect(certEventRead(fail_ev)[CERT_EV_KIND]).toBe(CERT_EVT_FAILED)

  // Idempotent version guard skips duplicate/older versions and commits only on success
  const seen = new Map()
  let runs = 0
  const first = await certVersionOnce(seen, 'Example.ORG.', 5, async (v) => {
    runs += 1
    return 'deployed-' + v
  })
  expect(first[CERT_ONCE_APPLIED]).toBe(true)
  expect(first[CERT_ONCE_RESULT]).toBe('deployed-5')
  const dup = await certVersionOnce(seen, 'example.org', 5, async () => {
    runs += 1
  })
  expect(dup).toEqual([false, undefined])
  expect(runs).toBe(1)

  await expect(
    certVersionOnce(seen, 'example.org', 6, async () => {
      throw Error('cdn down')
    })
  ).rejects.toThrow('cdn down')
  expect(seen.get('example.org')).toBe(5)
})

test('triggerWrap, triggerApp, and in-memory fixture enforce ack/retry/reject contracts', async () => {
  const env = mockEnv([['CF_TOKEN', 'secret-tok']], [['DB', 'mock']]),
    seen_versions = new Map(),
    worker = triggerApp([
      [
        '/deploy',
        async (ev, runtime_env) => {
          const parsed = certEventRead(ev)
          await certVersionOnce(
            seen_versions,
            parsed[CERT_EV_DOMAIN],
            parsed[CERT_EV_VERSION],
            async () => {
              expect(runtime_env.CF_TOKEN).toBe('secret-tok')
            }
          )
          return ack()
        }
      ],
      [
        '/fail-transient',
        async () => {
          const err = Error('upstream 503')
          err.code = 'CDN_503'
          throw err
        }
      ],
      [
        '/fail-perm',
        async () => {
          const err = Error('bad domain')
          err.reject = true
          err.code = 'BAD_DOMAIN'
          throw err
        }
      ]
    ]),
    r1 = await invokeTrigger(
      worker,
      mockCertEvent(CERT_EVT_ISSUED, '10', 'example.org', 1, FP, 1900000000000, [
        [FIXTURE_SUB_PATH, '/my-worker/deploy']
      ]),
      env
    )
  expect(r1).toEqual({ status: STATUS_ACK })

  const r2 = await invokeTrigger(
    worker,
    mockTriggerEvent('tick', {}, [[FIXTURE_SUB_PATH, '/fail-transient']]),
    env
  )
  expect(r2).toEqual({ status: STATUS_RETRY, code: 'CDN_503', msg: 'upstream 503' })

  const r3 = await invokeTrigger(
    worker,
    mockTriggerEvent('tick', {}, [[FIXTURE_SUB_PATH, '/fail-perm']]),
    env
  )
  expect(r3).toEqual({ status: STATUS_REJECT, code: 'BAD_DOMAIN', msg: 'bad domain' })

  expect(retry('E1', 'm')).toEqual({ status: 'retry', code: 'E1', msg: 'm' })
  expect(reject('E2', 'm')).toEqual({ status: 'reject', code: 'E2', msg: 'm' })
  expect(await triggerWrap(async () => {})({}, {})).toEqual({ status: 'ack' })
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
    input: 'virtual:trigger-probe',
    platform: 'browser',
    plugins: [
      {
        name: 'probe',
        resolveId: (id) => (id === 'virtual:trigger-probe' ? virtual_id : null),
        load: (id) =>
          id === virtual_id
            ? 'import { certEventRead } from "@anydb.run/trigger/cert"; export default certEventRead\n'
            : null
      }
    ]
  })
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
    mods = Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
  expect(mods.some((p) => p.endsWith('/trigger/src/cert.js'))).toBe(true)
  expect(mods.some((p) => p.endsWith('/trigger/src/fixture.js'))).toBe(false)
  expect(mods.some((p) => p.endsWith('/trigger/src/handler.js'))).toBe(false)
})
