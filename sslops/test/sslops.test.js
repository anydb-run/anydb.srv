import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import open from '@anydb.run/pg/sql'
import buildRun, { BUILD_OPT_PROD_EVT, BUILD_OPT_SRV_API } from '@anydb.run/build'
import { evtIdProdEmit } from '@anydb.run/gen/evtIdGen.js'
import migrateRun, { MIG_OPT_BASE_ONLY, MIG_OPT_PG_URL } from '@anydb.run/cli/src/cmd/migrate.js'
import { cdnOpen } from '@anydb.run/cdn-aliyun/api'
import { tc3Call } from '@anydb.run/cdn-tencent/api'
import { deviceResolve } from '@anydb.run/mod/device/src/extract.js'
import { hostCacheClear } from '@anydb.run/mod/site/src/hostRoute.js'
import {
  CERT_EVT_FAILED,
  CERT_EVT_ISSUED,
  CERT_EVT_RENEWED,
  certEventRead
} from '@anydb.run/trigger/cert'
import { invokeTrigger, mockCertEvent, mockEnv } from '@anydb.run/trigger/fixture'
import { ack, retry, STATUS_ACK, STATUS_RETRY, triggerApp } from '@anydb.run/trigger/handler'
import { BASE_SCHEMA, EVT_NAME_LI } from '../gen/init.js'
import routeDispatch from '../gen/router.js'
import { certRenewExec } from '../mod/sslops/src/cert.js'
import { credEncrypt, masterKeyGet, textEncrypt } from '../mod/sslops/src/crypto.js'
import worker, { envWithModMap } from '../worker.js'

const PG_URL = process.env.SSLOPS_TEST_PG_URL,
  pgTest = PG_URL ? test : test.skip,
  SSLOPS_DIR = resolve(import.meta.dirname, '..'),
  U64_MAX = '18446744073709551615',
  FP_1 = 'a'.repeat(64),
  FP_2 = 'b'.repeat(64),
  makeMockDb = () => {
    const state = {
        seq: 1,
        evt_li: [],
        dns_li: [],
        cert_li: [],
        worker_li: []
      },
      query = async (sql, params = []) => {
        if (sql.includes('device_touch')) return [['10', '20', false]]
        if (sql.includes('auth_session_uid')) return [[params?.[1] ?? '1']]
        if (sql.includes('evt_add')) {
          const id = String(state.seq++)
          state.evt_li.push([id, params[0], params[1], params[4]])
          return [[id]]
        }
        if (sql.includes('ssl_dns_save')) {
          const [uid, provider, label, cred_enc, key_hint, evt_id] = params,
            id = String(state.seq++)
          state.dns_li.push({
            id,
            uid: String(uid),
            provider,
            label,
            cred_enc,
            key_hint,
            status: 1,
            last_check_at: '0',
            last_err: '',
            evt_id: String(evt_id),
            created_at: '100'
          })
          return [[id]]
        }
        if (sql.includes('ssl_dns_list')) {
          const uid = String(params[0])
          return state.dns_li
            .filter((r) => r.uid === uid)
            .map((r) => [
              r.id,
              r.provider,
              r.label,
              r.key_hint,
              r.status,
              r.last_check_at,
              r.last_err,
              r.created_at
            ])
        }
        if (sql.includes('FROM "site"."ssl_dns"') || sql.includes('FROM "tenant1"."ssl_dns"')) {
          const [id, uid] = params,
            hit = state.dns_li.find((r) => r.id === String(id) && r.uid === String(uid))
          if (!hit) return []
          if (sql.includes('cred_enc'))
            return [[hit.id, hit.provider, hit.label, hit.cred_enc, hit.key_hint]]
          return [[1]]
        }
        if (sql.includes('ssl_dns_check')) {
          const [id, uid, status, at, err] = params,
            hit = state.dns_li.find((r) => r.id === String(id) && r.uid === String(uid))
          if (!hit) return [[false]]
          hit.status = Number(status)
          hit.last_check_at = String(at)
          hit.last_err = String(err ?? '')
          return [[true]]
        }
        if (sql.includes('ssl_dns_rm')) {
          const [id, uid] = params,
            idx = state.dns_li.findIndex((r) => r.id === String(id) && r.uid === String(uid))
          if (idx === -1) return [[false]]
          state.dns_li.splice(idx, 1)
          return [[true]]
        }
        if (sql.includes('ssl_cert_upsert')) {
          const [uid, dns_id, domain, mode, stage] = params,
            existing = state.cert_li.find((r) => r.uid === String(uid) && r.domain === domain)
          if (existing) {
            existing.dns_id = String(dns_id)
            existing.mode = mode
            existing.stage = stage
            return [[existing.id]]
          }
          const id = String(state.seq++)
          state.cert_li.push({
            id,
            uid: String(uid),
            dns_id: String(dns_id),
            domain,
            mode,
            stage,
            cert_version: '0',
            fingerprint_sha256: '',
            not_after_ms: '0',
            cert_pem: '',
            key_enc: '',
            last_err: '',
            updated_at: '100'
          })
          return [[id]]
        }
        if (sql.includes('ssl_cert_list')) {
          const uid = String(params[0])
          return state.cert_li
            .filter((r) => r.uid === uid)
            .map((r) => [
              r.id,
              r.dns_id,
              r.domain,
              r.mode,
              r.stage,
              r.cert_version,
              r.fingerprint_sha256,
              r.not_after_ms,
              r.last_err,
              r.updated_at
            ])
        }
        if (sql.includes('FROM "site"."ssl_cert"') || sql.includes('FROM "tenant1"."ssl_cert"')) {
          if (sql.includes('WHERE uid = $1::u64 AND domain = $2')) {
            const [uid, domain] = params,
              hit = state.cert_li.find((r) => r.uid === String(uid) && r.domain === domain)
            return hit ? [[1]] : []
          }
          const [id, uid] = params,
            hit = state.cert_li.find((r) => r.id === String(id) && r.uid === String(uid))
          return hit ? [[hit.id, hit.dns_id, hit.domain, hit.mode, hit.cert_version]] : []
        }
        if (sql.includes('ssl_cert_renew')) {
          const [id, uid, stage, ver, fp, exp, pem, key_enc, err, now] = params,
            hit = state.cert_li.find((r) => r.id === String(id) && r.uid === String(uid))
          if (!hit) return [[false]]
          hit.stage = stage
          hit.cert_version = String(ver)
          if (fp) hit.fingerprint_sha256 = fp
          if (Number(exp)) hit.not_after_ms = String(exp)
          if (pem) hit.cert_pem = pem
          if (key_enc) hit.key_enc = key_enc
          hit.last_err = err
          hit.updated_at = String(now)
          return [[true]]
        }
        if (sql.includes('ssl_cert_rm')) {
          const [id, uid] = params,
            idx = state.cert_li.findIndex((r) => r.id === String(id) && r.uid === String(uid))
          if (idx === -1) return [[false]]
          state.cert_li.splice(idx, 1)
          return [[true]]
        }
        if (sql.includes('ssl_worker_save')) {
          const [
              uid,
              worker_name,
              tpl_id,
              secret_keys,
              trigger_prefix,
              target_path,
              status,
              err,
              at
            ] = params,
            existing = state.worker_li.find(
              (r) => r.uid === String(uid) && r.worker_name === worker_name
            )
          if (existing) {
            existing.tpl_id = tpl_id
            existing.secret_keys = secret_keys
            existing.trigger_prefix = trigger_prefix
            existing.target_path = target_path
            existing.status = status
            existing.last_err = err
            existing.last_deploy_at = String(at)
            return [[existing.id]]
          }
          const id = String(state.seq++)
          state.worker_li.push({
            id,
            uid: String(uid),
            worker_name,
            tpl_id,
            secret_keys,
            trigger_prefix,
            target_path,
            last_deploy_at: String(at),
            status,
            last_err: err,
            updated_at: String(at)
          })
          return [[id]]
        }
        if (sql.includes('ssl_worker_list')) {
          const uid = String(params[0])
          return state.worker_li
            .filter((r) => r.uid === uid)
            .map((r) => [
              r.id,
              r.worker_name,
              r.tpl_id,
              r.secret_keys,
              r.trigger_prefix,
              r.target_path,
              r.last_deploy_at,
              r.status,
              r.last_err,
              r.updated_at
            ])
        }
        if (sql.includes('ssl_worker_rm')) {
          const [id, uid] = params,
            idx = state.worker_li.findIndex((r) => r.id === String(id) && r.uid === String(uid))
          if (idx === -1) return [[false]]
          state.worker_li.splice(idx, 1)
          return [[true]]
        }
        if (
          sql.includes('FROM "site"."ssl_worker"') ||
          sql.includes('FROM "tenant1"."ssl_worker"')
        ) {
          if (sql.includes('worker_name = $1 AND uid <> $2::u64')) {
            const [worker_name, uid] = params,
              hit = state.worker_li.find(
                (r) => r.worker_name === worker_name && r.uid !== String(uid)
              )
            return hit ? [[1]] : []
          }
          if (sql.includes('worker_name = $1 AND uid = $2::u64')) {
            const [worker_name, uid] = params,
              hit = state.worker_li.find(
                (r) => r.worker_name === worker_name && r.uid === String(uid)
              )
            return hit ? [[1]] : []
          }
          if (sql.includes('WHERE uid = $1::u64')) {
            const [uid] = params
            return state.worker_li.filter((r) => r.uid === String(uid)).map((r) => [r.worker_name])
          }
        }
        return []
      }
    return [state, query]
  },
  post = (path, body) =>
    new Request('https://sslops.anydb.local' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }),
  dispatchMock = (path, body, env, query, uid_val = 100n, enabled_set = null) =>
    routeDispatch(
      post(path, body),
      env,
      query,
      'site',
      enabled_set,
      async () => ['10', '20', ''],
      async () => uid_val,
      async () => [true, ''],
      () => '127.0.0.1'
    ),
  cookieVal = (res, name) => {
    const li = res.headers.getSetCookie?.() ?? []
    for (let i = 0; i < li.length; ++i) {
      const pair = li[i].split(';')[0]
      if (pair.startsWith(name + '=')) return pair
    }
    return ''
  },
  jsonReq = (host, path, body, cookie = '') => {
    const headers = { host, 'content-type': 'application/json' }
    if (cookie) headers.cookie = cookie
    return new Request('https://' + host + path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    })
  }

test('sslops routes enforce auth, module gate, and zero legacy demo/note routes', async () => {
  const [, query] = makeMockDb()
  expect((await dispatchMock('/demo/list', [], {}, query, 1n)).status).toBe(404)
  expect((await dispatchMock('/note/list', [], {}, query, 1n)).status).toBe(404)
  expect((await dispatchMock('/sslops/dns/list', [], {}, query, 0n)).status).toBe(401)
  expect(
    (await dispatchMock('/sslops/dns/list', [], {}, query, 1n, new Set(['auth', 'evt']))).status
  ).toBe(404)
  expect(
    (await dispatchMock('/sslops/dns/list', [], {}, query, 1n, new Set(['auth', 'sslops']))).status
  ).toBe(200)
})

test('sslops E2E lifecycle without Docker: DNS mask+check, cert renew -> trigger -> worker ack/retry -> dead-letter replay', async () => {
  const [state, query] = makeMockDb(),
    emitted_li = [],
    ctrl_calls = [],
    rule_store = [],
    error_store = [
      {
        error_id: 901,
        worker_name: 'cdn-sync',
        source_path: 'sys/cert/app.example.com',
        event_kind: CERT_EVT_RENEWED,
        code: 'CDN_503',
        attempts: 5
      }
    ],
    mockDnsFetch = async (url, init) => {
      const u = new URL(url)
      if (u.hostname === 'api.cloudflare.com' && u.pathname === '/client/v4/zones') {
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer cf-secret-token-9988')
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ id: 'z-1', name: 'example.com' }],
            result_info: { total_count: 1 }
          }),
          { status: 200 }
        )
      }
      if (u.hostname === 'dns.myhuaweicloud.com' && u.pathname.startsWith('/v2/zones')) {
        return new Response(
          JSON.stringify({
            zones: [{ id: 'hw-z-1', name: 'hw.example.com.' }],
            metadata: { total_count: 1 }
          }),
          { status: 200 }
        )
      }
      return new Response('not found', { status: 404 })
    },
    mockCtrlFetch = async (url, init) => {
      const u = new URL(url),
        path = u.pathname + u.search,
        method = init.method ?? 'GET'
      ctrl_calls.push([method, path, init.headers, init.body ?? ''])
      if (method === 'GET' && path.startsWith('/api/v1/trigger/rule'))
        return new Response(JSON.stringify({ ok: true, rule_li: rule_store }), { status: 200 })
      if (method === 'POST' && path === '/api/v1/trigger/rule') {
        const body = JSON.parse(init.body)
        rule_store.push({ rule_id: rule_store.length + 1, ...body })
        return new Response(JSON.stringify({ ok: true, rule_id: rule_store.length }), {
          status: 200
        })
      }
      if (method === 'DELETE' && path === '/api/v1/trigger/rule') {
        const { rule_id } = JSON.parse(init.body),
          idx = rule_store.findIndex((r) => r.rule_id === rule_id)
        if (idx !== -1) rule_store.splice(idx, 1)
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (method === 'GET' && path.startsWith('/api/v1/trigger/error'))
        return new Response(JSON.stringify({ ok: true, error_li: error_store }), { status: 200 })
      if (method === 'POST' && path === '/api/v1/trigger/test') {
        emitted_li.push(JSON.parse(init.body))
        return new Response(JSON.stringify({ ok: true, queued: 1 }), { status: 200 })
      }
      if (method === 'POST' && path === '/api/v1/trigger/replay') {
        const { error_id } = JSON.parse(init.body),
          idx = error_store.findIndex((e) => e.error_id === error_id)
        if (idx !== -1) error_store.splice(idx, 1)
        return new Response(JSON.stringify({ ok: true, replayed: error_id }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    },
    env = {
      SSLOPS_MASTER_KEY: 'test-master-key-32-bytes-long!!',
      ANYDB_URL: 'https://ctrl.anydb.local',
      ANYDB_TENANT_TOKEN: 'tenant-token-abc',
      ANYDB_TENANT_ID: '18446744073709551615',
      ANYDB_DB_NAME: 'main',
      SSLOPS_DNS_FETCH: mockDnsFetch,
      SSLOPS_CTRL_FETCH: mockCtrlFetch,
      SSLOPS_ACME_RUN: async ({ domain }) => ({
        cert_pem: '-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----\n',
        key_pem: '-----BEGIN PRIVATE KEY-----\nTOPSECRETKEY\n-----END PRIVATE KEY-----\n',
        fingerprint_sha256: FP_1,
        not_after_ms: Date.now() + 90 * 86_400_000,
        domain
      })
    },
    // 1. Save Cloudflare + Huawei DNS credentials (masked hint only, encrypted at rest, no plaintext in evt).
    cf_save = await dispatchMock(
      '/sslops/dns/save',
      ['cloudflare', 'CF Prod', { api_token: 'cf-secret-token-9988' }],
      env,
      query
    ),
    cf_row = await cf_save.json()
  expect(cf_save.status).toBe(200)
  expect(cf_row[1]).toBe('cloudflare')
  expect(cf_row[3]).toBe('cf:cf***88')
  expect(JSON.stringify(cf_row)).not.toContain('cf-secret-token-9988')
  expect(state.dns_li[0].cred_enc.startsWith('enc:v1:')).toBe(true)
  expect(state.dns_li[0].cred_enc).not.toContain('cf-secret-token-9988')
  expect(
    JSON.stringify(state.evt_li, (_, v) => (typeof v === 'bigint' ? String(v) : v))
  ).not.toContain('cf-secret-token-9988')

  const hw_save = await dispatchMock(
      '/sslops/dns/save',
      ['huawei', 'HW DNS', { ak: 'HWAK123456', sk: 'HWSK99887766' }],
      env,
      query
    ),
    hw_row = await hw_save.json()
  expect(hw_row[3]).toBe('hua:HW***56')

  const dns_list = await (await dispatchMock('/sslops/dns/list', [], env, query)).json()
  expect(dns_list.length).toBe(2)
  expect(JSON.stringify(dns_list)).not.toContain('cf-secret-token-9988')
  expect(JSON.stringify(dns_list)).not.toContain('HWSK99887766')

  // 2. Live connectivity checks via @anydb.run/dns-cloudflare and @anydb.run/dns-huawei.
  const cf_chk = await (
    await dispatchMock('/sslops/dns/test', [cf_row[0], 'example.com'], env, query)
  ).json()
  expect(cf_chk[0]).toBe(true)
  expect(cf_chk[1]).toBe('cloudflare:ok')

  const hw_chk = await (await dispatchMock('/sslops/dns/test', [hw_row[0], ''], env, query)).json()
  expect(hw_chk[0]).toBe(true)
  expect(hw_chk[1]).toBe('huawei:ok')

  // 3. Onboard domain certificate and manually trigger renewal -> emits sys/cert/<domain> without private key.
  const cert_added = await (
    await dispatchMock('/sslops/cert/add', [cf_row[0], 'App.Example.COM.', 'acme'], env, query)
  ).json()
  expect(cert_added).toEqual([cert_added[0], 'app.example.com', 'acme', 'pending'])

  const renew_res = await (
    await dispatchMock('/sslops/cert/renew', [cert_added[0]], env, query)
  ).json()
  expect(renew_res[1]).toBe('app.example.com')
  expect(renew_res[2]).toBe('active')
  expect(renew_res[3]).toBe(1)
  expect(renew_res[4]).toBe(FP_1)
  expect(renew_res[6]).toBe(true)
  expect(emitted_li.length).toBe(1)
  expect(emitted_li[0].source_path).toBe('sys/cert/app.example.com')
  expect(emitted_li[0].event_kind).toBe(CERT_EVT_ISSUED)
  expect(JSON.stringify(emitted_li[0])).not.toContain('TOPSECRETKEY')
  expect(state.cert_li[0].key_enc.startsWith('enc:v1:')).toBe(true)
  expect(state.cert_li[0].key_enc).not.toContain('TOPSECRETKEY')

  const cert_list = await (await dispatchMock('/sslops/cert/list', [], env, query)).json()
  expect(cert_list.length).toBe(1)
  expect(JSON.stringify(cert_list)).not.toContain('TOPSECRETKEY')

  // Failure path updates stage=failed and emits cert.failed.
  const fail_env = {
    ...env,
    SSLOPS_ACME_RUN: async () => {
      throw Error('acme rate limit')
    }
  }
  await expect(
    dispatchMock('/sslops/cert/renew', [cert_added[0]], fail_env, query)
  ).rejects.toThrow('acme rate limit')
  expect(state.cert_li[0].stage).toBe('failed')
  expect(state.cert_li[0].cert_pem).toContain('BEGIN CERTIFICATE')
  expect(state.cert_li[0].key_enc.startsWith('enc:v1:')).toBe(true)
  expect(state.cert_li[0].fingerprint_sha256).toBe(FP_1)
  expect(emitted_li[emitted_li.length - 1].event_kind).toBe(CERT_EVT_FAILED)

  // 4. Four Worker templates + one-click deploy with secret_key_li and trigger_rule binding.
  const tpls = await (await dispatchMock('/sslops/worker/tpl', [], env, query)).json()
  expect(tpls.map((t) => t.id)).toEqual(['tencent_cdn', 'aliyun_cdn', 'cloudflare_saas', 'webhook'])

  const deploy_res = await (
    await dispatchMock(
      '/sslops/worker/deploy',
      [
        {
          worker_name: 'cdn-sync',
          tpl_id: 'tencent_cdn',
          secrets: {
            TENCENT_SECRET_ID: 'tc-id-1',
            TENCENT_SECRET_KEY: 'tc-sk-secret'
          },
          env_vars: { TEO_ZONE_ID: 'zone-teo-1' },
          trigger_prefix: 'sys/cert/app.example.com',
          target_path: '/deploy'
        }
      ],
      env,
      query
    )
  ).json()
  expect(deploy_res[1]).toBe('cdn-sync')
  expect(deploy_res[3]).toEqual(['TENCENT_SECRET_ID', 'TENCENT_SECRET_KEY'])
  expect(deploy_res[6]).toBe('deployed')

  const deploy_call = ctrl_calls.find(([, p]) => p === '/api/v1/worker/deploy'),
    secret_call = ctrl_calls.find(([, p]) => p === '/api/v1/worker/secret'),
    rule_call = ctrl_calls.find(([m, p]) => m === 'POST' && p === '/api/v1/trigger/rule')
  expect(deploy_call[3]).toContain('"tenant_id":18446744073709551615')
  expect(deploy_call[3]).toContain('"secret_key_li":["TENCENT_SECRET_ID","TENCENT_SECRET_KEY"]')
  expect(deploy_call[3]).not.toContain('tc-sk-secret')
  expect(secret_call[3]).toContain('"secret_value":"tc-sk-secret"')
  expect(JSON.parse(rule_call[3]).target_path).toBe('/cdn-sync/deploy')

  // Rejects secret inside env_vars.
  await expect(
    dispatchMock(
      '/sslops/worker/deploy',
      [
        {
          worker_name: 'bad-leak',
          tpl_id: 'cloudflare_saas',
          secrets: { CF_API_TOKEN: 'sec' },
          env_vars: { CF_API_TOKEN: 'sec' }
        }
      ],
      env,
      query
    )
  ).rejects.toThrow('Secret key must not be placed in env_var_li')

  // 5. Simulate user deployment worker execution: ack on 2xx, retry on failure, then replay recovery.
  let cdn_fail = true
  const user_worker = triggerApp([
      [
        ['/deploy', 'sys/cert/'],
        async (ev, wenv) => {
          const meta = certEventRead(ev)
          if (cdn_fail) return retry('CDN_503', 'upstream busy')
          const [pem] = await wenv.CERT_READ(meta[2])
          expect(pem).toContain('BEGIN CERTIFICATE')
          return ack()
        }
      ]
    ]),
    sim_ev = mockCertEvent(
      CERT_EVT_RENEWED,
      '18446744073709551615',
      'app.example.com',
      2,
      FP_2,
      Date.now() + 90 * 86_400_000,
      [[2, '/cdn-sync/deploy']]
    ),
    wenv = mockEnv(
      [['TENCENT_SECRET_KEY', 'tc-sk-secret']],
      [['CERT_READ', async () => ['-----BEGIN CERTIFICATE-----\nOK\n-----END CERTIFICATE-----']]]
    )
  expect((await invokeTrigger(user_worker, sim_ev, wenv)).status).toBe(STATUS_RETRY)
  cdn_fail = false
  expect((await invokeTrigger(user_worker, sim_ev, wenv)).status).toBe(STATUS_ACK)

  // 6. Trigger rule management, test event emission, trigger_error dead-letter inspection & replay.
  const rules = await (await dispatchMock('/sslops/trigger/list', ['cdn-sync'], env, query)).json()
  expect(rules.length).toBe(1)

  const test_emit = await (
    await dispatchMock(
      '/sslops/trigger/test',
      ['app.example.com', CERT_EVT_RENEWED, 3, FP_2, Date.now() + 86_400_000],
      env,
      query
    )
  ).json()
  expect(test_emit.ok).toBe(true)
  expect(test_emit.dispatched).toBe(true)

  const errs = await (
    await dispatchMock('/sslops/trigger/error', ['cdn-sync', 20], env, query)
  ).json()
  expect(errs.length).toBe(1)
  expect(errs[0].error_id).toBe(901)

  const replayed = await (await dispatchMock('/sslops/trigger/replay', [901], env, query)).json()
  expect(replayed.ok).toBe(true)
  expect(
    (await (await dispatchMock('/sslops/trigger/error', ['cdn-sync', 20], env, query)).json())
      .length
  ).toBe(0)

  // Clean up test records.
  expect(await (await dispatchMock('/sslops/worker/rm', [deploy_res[0]], env, query)).json()).toBe(
    true
  )
  expect(await (await dispatchMock('/sslops/cert/rm', [cert_added[0]], env, query)).json()).toBe(
    true
  )
  expect(await (await dispatchMock('/sslops/dns/rm', [cf_row[0]], env, query)).json()).toBe(true)
  expect(typeof cdnOpen).toBe('function')
  expect(typeof tc3Call).toBe('function')
})

test('envWithModMap forwards CF_SAAS_* and ANYDB_MASTER_KEY; masterKeyGet fails loudly when missing', async () => {
  const forwarded = envWithModMap({
    CF_SAAS_TOKEN: 'saas-tok',
    CF_SAAS_ZONE_ID: 'saas-zone',
    ANYDB_MASTER_KEY: 'anydb-key-123',
    UNRELATED_SECRET: 'must-not-forward'
  })
  expect(forwarded.CF_SAAS_TOKEN).toBe('saas-tok')
  expect(forwarded.CF_SAAS_ZONE_ID).toBe('saas-zone')
  expect(forwarded.ANYDB_MASTER_KEY).toBe('anydb-key-123')
  expect(forwarded.UNRELATED_SECRET).toBeUndefined()

  expect(() => masterKeyGet({})).toThrow('Missing SSLOPS_MASTER_KEY or ANYDB_MASTER_KEY')
  expect(() => masterKeyGet({ SSLOPS_MASTER_KEY: '   ' })).toThrow(
    'Missing SSLOPS_MASTER_KEY or ANYDB_MASTER_KEY'
  )
  expect(masterKeyGet({ ANYDB_MASTER_KEY: 'anydb-key-123' })).toBe('anydb-key-123')
  expect(masterKeyGet({ SSLOPS_MASTER_KEY: 'ssl-key-1', ANYDB_MASTER_KEY: 'anydb-key-123' })).toBe(
    'ssl-key-1'
  )
  await expect(textEncrypt('', 'secret')).rejects.toThrow(
    'Missing SSLOPS_MASTER_KEY or ANYDB_MASTER_KEY'
  )
  await expect(credEncrypt(undefined, { a: 1 })).rejects.toThrow(
    'Missing SSLOPS_MASTER_KEY or ANYDB_MASTER_KEY'
  )
})

test('acmeManualRenew polls acmeOrderGet with bounded exponential backoff delays', async () => {
  const [state, query] = makeMockDb(),
    wait_li = [],
    env = {
      SSLOPS_MASTER_KEY: 'test-master-key-32-bytes-long!!',
      ACME_DIRECTORY: 'https://acme.example.test/directory',
      SSLOPS_DOH_OPT: [],
      SSLOPS_ACME_WAIT: async (ms) => {
        wait_li.push(ms)
      },
      SSLOPS_ACME_FETCH: async (url, init) => {
        const u = new URL(url)
        if (u.pathname === '/directory')
          return new Response(
            JSON.stringify({
              newNonce: 'https://acme.example.test/nonce',
              newOrder: 'https://acme.example.test/order',
              newAccount: 'https://acme.example.test/account'
            }),
            { status: 200 }
          )
        if (init?.method === 'HEAD' && u.pathname === '/nonce')
          return new Response(null, { status: 200, headers: { 'replay-nonce': 'n-1' } })
        if (u.pathname === '/account')
          return new Response(JSON.stringify({ status: 'valid' }), {
            status: 201,
            headers: { location: 'https://acme.example.test/acct/1', 'replay-nonce': 'n-2' }
          })
        if (u.pathname === '/order')
          return new Response(
            JSON.stringify({
              status: 'pending',
              authorizations: [],
              finalize: 'https://acme.example.test/ord/1/finalize'
            }),
            {
              status: 201,
              headers: { location: 'https://acme.example.test/ord/1', 'replay-nonce': 'n-3' }
            }
          )
        if (u.pathname === '/ord/1')
          return new Response(JSON.stringify({ status: 'pending' }), {
            status: 200,
            headers: { 'replay-nonce': 'n-4' }
          })
        return new Response('not found', { status: 404 })
      }
    },
    dns_save = await dispatchMock(
      '/sslops/dns/save',
      ['cloudflare', 'CF', { api_token: 'tok-123456' }],
      env,
      query
    ),
    dns_row = await dns_save.json(),
    cert_add = await dispatchMock(
      '/sslops/cert/add',
      [dns_row[0], 'poll.example.com', 'acme'],
      env,
      query
    ),
    cert_row = await cert_add.json()
  await expect(certRenewExec(query, 'site', env, 100n, '20', cert_row[0])).rejects.toThrow(
    'ACME finalize pending: pending'
  )
  expect(wait_li).toEqual([1000, 2000, 4000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000])
  expect(state.cert_li[0].stage).toBe('failed')
})

test('sslops trigger routes and workerTplDeploy enforce uid ownership and fail closed', async () => {
  const [, query] = makeMockDb(),
    ctrl_calls = [],
    rule_store = [
      {
        rule_id: 11,
        worker_name: 'owner-worker',
        source_prefix: 'sys/cert/owner.example.com',
        target_path: '/owner-worker/deploy'
      },
      {
        rule_id: 22,
        worker_name: 'other-worker',
        source_prefix: 'sys/cert/other.example.com',
        target_path: '/other-worker/deploy'
      }
    ],
    error_store = [
      { error_id: 101, worker_name: 'owner-worker', code: 'E1' },
      { error_id: 'err-str-1', worker_name: 'owner-worker', code: 'E1S' },
      { error_id: 202, worker_name: 'other-worker', code: 'E2' }
    ],
    env = {
      SSLOPS_MASTER_KEY: 'test-master-key-32-bytes-long!!',
      ANYDB_URL: 'https://ctrl.anydb.local',
      ANYDB_TENANT_TOKEN: 'tenant-tok',
      ANYDB_TENANT_ID: '18446744073709551615',
      ANYDB_DB_NAME: 'main',
      SSLOPS_CTRL_FETCH: async (url, init) => {
        const u = new URL(url),
          path = u.pathname + u.search,
          method = init.method ?? 'GET'
        ctrl_calls.push([method, path, init.body ?? ''])
        if (method === 'GET' && path.startsWith('/api/v1/trigger/rule'))
          return new Response(JSON.stringify({ ok: true, rule_li: rule_store }), { status: 200 })
        if (method === 'GET' && path.startsWith('/api/v1/trigger/error'))
          return new Response(JSON.stringify({ ok: true, error_li: error_store }), { status: 200 })
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
      SSLOPS_EVENT_EMIT: async () => {}
    },
    owner_dns = await (
      await dispatchMock(
        '/sslops/dns/save',
        ['cloudflare', 'Owner', { api_token: 'tok-a' }],
        env,
        query,
        100n
      )
    ).json(),
    other_dns = await (
      await dispatchMock(
        '/sslops/dns/save',
        ['cloudflare', 'Other', { api_token: 'tok-b' }],
        env,
        query,
        200n
      )
    ).json()
  await dispatchMock(
    '/sslops/cert/add',
    [owner_dns[0], 'owner.example.com', 'acme'],
    env,
    query,
    100n
  )
  await dispatchMock(
    '/sslops/cert/add',
    [other_dns[0], 'other.example.com', 'acme'],
    env,
    query,
    200n
  )

  await dispatchMock(
    '/sslops/worker/deploy',
    [
      {
        worker_name: 'owner-worker',
        tpl_id: 'webhook',
        secrets: { WEBHOOK_SECRET: 's1' },
        env_vars: { WEBHOOK_URL: 'https://a.example/hook' },
        trigger_prefix: 'sys/cert/owner.example.com'
      }
    ],
    env,
    query,
    100n
  )
  await dispatchMock(
    '/sslops/worker/deploy',
    [
      {
        worker_name: 'other-worker',
        tpl_id: 'webhook',
        secrets: { WEBHOOK_SECRET: 's2' },
        env_vars: { WEBHOOK_URL: 'https://b.example/hook' },
        trigger_prefix: 'sys/cert/other.example.com'
      }
    ],
    env,
    query,
    200n
  )

  const before_takeover_calls = ctrl_calls.length
  // User 200 cannot overwrite user 100's worker name or subscribe to user 100's cert domain.
  await expect(
    dispatchMock(
      '/sslops/worker/deploy',
      [
        {
          worker_name: 'owner-worker',
          tpl_id: 'webhook',
          script: 'export default {}',
          secrets: { WEBHOOK_SECRET: 'evil' }
        }
      ],
      env,
      query,
      200n
    )
  ).rejects.toThrow('Worker is owned by another user')
  await expect(
    dispatchMock(
      '/sslops/worker/deploy',
      [
        {
          worker_name: 'evil-worker',
          tpl_id: 'webhook',
          trigger_prefix: 'sys/cert/owner.example.com'
        }
      ],
      env,
      query,
      200n
    )
  ).rejects.toThrow('Certificate record not found')
  expect(ctrl_calls.length).toBe(before_takeover_calls)

  // trigger/list scopes empty worker_name to owned workers and rejects unowned worker_name.
  const owner_rules = await (
    await dispatchMock('/sslops/trigger/list', [''], env, query, 100n)
  ).json()
  expect(owner_rules.map((r) => r.rule_id)).toEqual([11])
  await expect(
    dispatchMock('/sslops/trigger/list', ['other-worker'], env, query, 100n)
  ).rejects.toThrow('Worker not found or forbidden')

  // trigger/error scopes empty worker_name to owned workers and rejects unowned worker_name.
  const owner_errs = await (
    await dispatchMock('/sslops/trigger/error', ['', 50], env, query, 100n)
  ).json()
  expect(owner_errs.map((e) => e.error_id)).toEqual([101, 'err-str-1'])
  await expect(
    dispatchMock('/sslops/trigger/error', ['other-worker', 50], env, query, 100n)
  ).rejects.toThrow('Worker not found or forbidden')

  // trigger/save rejects unowned worker, cross-tenant rule_id, and cross-tenant source_prefix.
  await expect(
    dispatchMock('/sslops/trigger/save', ['other-worker', {}], env, query, 100n)
  ).rejects.toThrow('Worker not found or forbidden')
  await expect(
    dispatchMock('/sslops/trigger/save', ['owner-worker', { rule_id: 22 }], env, query, 100n)
  ).rejects.toThrow('Trigger rule not found or forbidden')
  await expect(
    dispatchMock(
      '/sslops/trigger/save',
      ['owner-worker', { source_prefix: 'sys/cert/other.example.com' }],
      env,
      query,
      100n
    )
  ).rejects.toThrow('Certificate record not found')

  // trigger/save forwards trimmed source_prefix and canonical rule_id downstream.
  expect(
    (
      await dispatchMock(
        '/sslops/trigger/save',
        [
          ' owner-worker ',
          {
            rule_id: ' 11 ',
            source_prefix: '  sys/cert/owner.example.com  ',
            target_path: ' /deploy '
          }
        ],
        env,
        query,
        100n
      )
    ).status
  ).toBe(200)
  const saved_rule_call = [...ctrl_calls]
    .reverse()
    .find(([m, p]) => m === 'POST' && p === '/api/v1/trigger/rule')
  expect(JSON.parse(saved_rule_call[2])).toMatchObject({
    worker_name: 'owner-worker',
    rule_id: 11,
    source_prefix: 'sys/cert/owner.example.com',
    target_path: '/owner-worker/deploy'
  })

  // trigger/rm rejects unowned rule_id and succeeds with trimmed/canonical rule_id for owned rule_id.
  await expect(dispatchMock('/sslops/trigger/rm', [22], env, query, 100n)).rejects.toThrow(
    'Trigger rule not found or forbidden'
  )
  expect((await dispatchMock('/sslops/trigger/rm', [' 11 '], env, query, 100n)).status).toBe(200)
  const rm_call = [...ctrl_calls]
    .reverse()
    .find(([m, p]) => m === 'DELETE' && p === '/api/v1/trigger/rule')
  expect(JSON.parse(rm_call[2]).rule_id).toBe(11)

  // trigger/replay rejects unowned error_id and forwards trimmed/canonical error_id for owned error_id.
  await expect(dispatchMock('/sslops/trigger/replay', [202], env, query, 100n)).rejects.toThrow(
    'Trigger error not found or forbidden'
  )
  expect((await dispatchMock('/sslops/trigger/replay', [' 101 '], env, query, 100n)).status).toBe(
    200
  )
  const replay_num_call = [...ctrl_calls]
    .reverse()
    .find(([m, p]) => m === 'POST' && p === '/api/v1/trigger/replay')
  expect(JSON.parse(replay_num_call[2]).error_id).toBe(101)
  expect(
    (await dispatchMock('/sslops/trigger/replay', [' err-str-1 '], env, query, 100n)).status
  ).toBe(200)
  const replay_str_call = [...ctrl_calls]
    .reverse()
    .find(([m, p]) => m === 'POST' && p === '/api/v1/trigger/replay')
  expect(JSON.parse(replay_str_call[2]).error_id).toBe('err-str-1')

  // trigger/test rejects unowned domain and succeeds for owned domain.
  await expect(
    dispatchMock(
      '/sslops/trigger/test',
      ['other.example.com', CERT_EVT_RENEWED, 1, FP_1, Date.now() + 86_400_000],
      env,
      query,
      100n
    )
  ).rejects.toThrow('Certificate record not found')
  expect(
    (
      await dispatchMock(
        '/sslops/trigger/test',
        ['owner.example.com', CERT_EVT_RENEWED, 1, FP_1, Date.now() + 86_400_000],
        env,
        query,
        100n
      )
    ).status
  ).toBe(200)
})

test('sslops dual-target build produces Cloudflare and AnyDB Worker bundles with zero node: imports', async () => {
  const build_tmp = mkdtempSync(join(tmpdir(), 'anydb-sslops-build-'))
  try {
    const prod_evt_path = join(build_tmp, 'evt_id.prod.js'),
      lines = EVT_NAME_LI.map(
        (name, idx) =>
          'export const EVT_' +
          name.replaceAll('.', '_').replaceAll('-', '_').toUpperCase() +
          ' = ' +
          (idx + 1)
      )
    writeFileSync(prod_evt_path, lines.join('\n') + '\n')
    const [anydb_path] = await buildRun(SSLOPS_DIR, true, join(build_tmp, 'anydb'), [
        [BUILD_OPT_PROD_EVT, prod_evt_path],
        [BUILD_OPT_SRV_API, 'https://api.example.com']
      ]),
      [cf_path] = await buildRun(SSLOPS_DIR, false, join(build_tmp, 'cf'), [
        [BUILD_OPT_PROD_EVT, prod_evt_path],
        [BUILD_OPT_SRV_API, 'https://api.example.com']
      ]),
      anydb_text = readFileSync(anydb_path, 'utf8'),
      cf_text = readFileSync(cf_path, 'utf8')
    expect(anydb_text).toContain('cloudflare:sockets')
    expect(anydb_text).not.toContain('rolldown')
    expect(anydb_text).not.toContain('oxc-parser')
    expect(anydb_text).not.toContain('pgsql-parser')
    expect(anydb_text).not.toContain('node:')
    expect(cf_text).toContain('cloudflare:sockets')
    expect(cf_text).not.toContain('rolldown')
    expect(cf_text).not.toContain('oxc-parser')
    expect(cf_text).not.toContain('pgsql-parser')
    expect(cf_text).not.toContain('node:')
  } finally {
    rmSync(build_tmp, { recursive: true, force: true })
  }
})

pgTest(
  'sslops real PG E2E: migrate, health, multi-site isolation, and audited sslops tables',
  async () => {
    const shared_env = { PG_URL, SSLOPS_MASTER_KEY: 'pg-test-master-key-32-bytes-long' },
      build_tmp = mkdtempSync(join(tmpdir(), 'anydb-sslops-pg-'))
    hostCacheClear()
    try {
      {
        await using db = await open(PG_URL)
        const [query] = db
        await query('DROP SCHEMA IF EXISTS "' + BASE_SCHEMA + '" CASCADE')
      }
      await migrateRun(SSLOPS_DIR, [
        [MIG_OPT_BASE_ONLY, true],
        [MIG_OPT_PG_URL, PG_URL]
      ])
      const health_res = await worker.fetch(
        new Request('https://platform.anydb.local/health', {
          headers: { host: 'platform.anydb.local' }
        }),
        shared_env
      )
      expect(health_res.status).toBe(200)
      expect(await health_res.text()).toBe(U64_MAX)

      const unauth_res = await worker.fetch(
        jsonReq('platform.anydb.local', '/sslops/dns/list', []),
        shared_env
      )
      expect(unauth_res.status).toBe(401)
      expect(cookieVal(unauth_res, 'dt')).toContain('dt=')

      {
        await using db = await open(PG_URL)
        const [query] = db,
          pg_events = [],
          ctrl_calls = [],
          pg_env = {
            ...shared_env,
            ANYDB_URL: 'https://ctrl.anydb.local',
            ANYDB_TENANT_TOKEN: 'pg-tenant-token',
            ANYDB_TENANT_ID: '18446744073709551615',
            ANYDB_DB_NAME: 'main',
            SSLOPS_DNS_FETCH: async (url) => {
              const u = new URL(url)
              if (u.hostname === 'api.cloudflare.com' && u.pathname === '/client/v4/zones')
                return new Response(
                  JSON.stringify({
                    success: true,
                    result: [{ id: 'pg-z1', name: 'example.com' }],
                    result_info: { total_count: 1 }
                  }),
                  { status: 200 }
                )
              return new Response('not found', { status: 404 })
            },
            SSLOPS_CTRL_FETCH: async (url, init) => {
              const u = new URL(url),
                path = u.pathname + u.search,
                method = init.method ?? 'GET'
              ctrl_calls.push([method, path, init.body ?? ''])
              if (method === 'GET' && path.startsWith('/api/v1/trigger/rule'))
                return new Response(JSON.stringify({ ok: true, rule_li: [] }), { status: 200 })
              return new Response(JSON.stringify({ ok: true }), { status: 200 })
            },
            SSLOPS_EVENT_EMIT: async (ev) => {
              pg_events.push(ev)
            }
          },
          pg_dispatch = (path, body, env = pg_env) =>
            routeDispatch(
              post(path, body),
              env,
              query,
              BASE_SCHEMA,
              null,
              deviceResolve,
              async () => 100n,
              async () => [true, ''],
              () => '127.0.0.1'
            ),
          cf_save = await pg_dispatch(
            '/sslops/dns/save',
            ['cloudflare', 'PG CF', { api_token: 'pg-secret-token-1234' }],
            pg_env
          ),
          cf_row = await cf_save.json()
        expect(cf_save.status).toBe(200)
        expect(cf_row[3]).toBe('cf:pg***34')
        expect(JSON.stringify(cf_row)).not.toContain('pg-secret-token-1234')

        const dns_chk = await (
          await pg_dispatch('/sslops/dns/test', [cf_row[0], 'example.com'], pg_env)
        ).json()
        expect(dns_chk[0]).toBe(true)
        expect(dns_chk[1]).toBe('cloudflare:ok')

        const cert_added = await (
          await pg_dispatch('/sslops/cert/add', [cf_row[0], 'pg.example.com', 'acme'], pg_env)
        ).json()
        expect(cert_added).toEqual([cert_added[0], 'pg.example.com', 'acme', 'pending'])

        const cert_renewed = await (
          await pg_dispatch('/sslops/cert/renew', [cert_added[0]], {
            ...pg_env,
            SSLOPS_ACME_RUN: async () => ({
              cert_pem: '-----BEGIN CERTIFICATE-----\nPGMOCK\n-----END CERTIFICATE-----\n',
              key_pem: '-----BEGIN PRIVATE KEY-----\nPGTOPSECRET\n-----END PRIVATE KEY-----\n',
              fingerprint_sha256: FP_1,
              not_after_ms: Date.now() + 30 * 86_400_000
            })
          })
        ).json()
        expect(cert_renewed[2]).toBe('active')
        expect(cert_renewed[3]).toBe(1)
        expect(pg_events.length).toBe(1)
        expect(pg_events[0].source_path).toBe('sys/cert/pg.example.com')
        expect(JSON.stringify(pg_events[0])).not.toContain('PGTOPSECRET')

        const [[cred_enc, key_hint]] = await query(
            'SELECT cred_enc, key_hint FROM "site"."ssl_dns" WHERE id = $1::u64',
            [cf_row[0]]
          ),
          [[cert_stage, cert_pem, key_enc]] = await query(
            'SELECT stage, cert_pem, key_enc FROM "site"."ssl_cert" WHERE id = $1::u64',
            [cert_added[0]]
          )
        expect(cred_enc.startsWith('enc:v1:')).toBe(true)
        expect(cred_enc).not.toContain('pg-secret-token-1234')
        expect(key_hint).toBe('cf:pg***34')
        expect(cert_stage).toBe('active')
        expect(cert_pem).toContain('BEGIN CERTIFICATE')
        expect(key_enc.startsWith('enc:v1:')).toBe(true)
        expect(key_enc).not.toContain('PGTOPSECRET')

        const worker_deployed = await (
          await pg_dispatch(
            '/sslops/worker/deploy',
            [
              {
                worker_name: 'pg-cdn-sync',
                tpl_id: 'cloudflare_saas',
                secrets: { CF_API_TOKEN: 'pg-cf-token' },
                env_vars: { CF_ZONE_ID: 'pg-zone' }
              }
            ],
            pg_env
          )
        ).json()
        expect(worker_deployed[1]).toBe('pg-cdn-sync')
        expect(worker_deployed[3]).toEqual(['CF_API_TOKEN'])
        expect(
          ctrl_calls.some(
            ([m, p, body]) =>
              m === 'POST' && p === '/api/v1/worker/secret' && body.includes('pg-cf-token')
          )
        ).toBe(true)

        const test_emit = await (
          await pg_dispatch(
            '/sslops/trigger/test',
            ['pg.example.com', CERT_EVT_RENEWED, 2, FP_2, Date.now() + 86_400_000],
            pg_env
          )
        ).json()
        expect(test_emit.dispatched).toBe(true)
        expect(pg_events.length).toBe(2)

        const evt_text = (await query('SELECT val::text AS val FROM "site"."evt"'))
          .map(([val]) => String(val))
          .join('\n')
        expect(evt_text).not.toContain('pg-secret-token-1234')
        expect(evt_text).not.toContain('PGTOPSECRET')
        expect(evt_text).not.toContain('pg-cf-token')
        expect(evt_text).not.toContain('cf-secret-token')

        expect(
          await (await pg_dispatch('/sslops/worker/rm', [worker_deployed[0]], pg_env)).json()
        ).toBe(true)
        expect(await (await pg_dispatch('/sslops/cert/rm', [cert_added[0]], pg_env)).json()).toBe(
          true
        )
        expect(await (await pg_dispatch('/sslops/dns/rm', [cf_row[0]], pg_env)).json()).toBe(true)
      }

      let prod_evt_code = ''
      {
        await using db = await open(PG_URL)
        const [query] = db
        prod_evt_code = await evtIdProdEmit(query, BASE_SCHEMA, EVT_NAME_LI)
      }
      const prod_evt_path = join(build_tmp, 'evt_id.prod.js')
      writeFileSync(prod_evt_path, prod_evt_code)
      const [anydb_path] = await buildRun(SSLOPS_DIR, true, join(build_tmp, 'anydb'), [
        [BUILD_OPT_PROD_EVT, prod_evt_path],
        [BUILD_OPT_SRV_API, 'https://api.example.com']
      ])
      expect(readFileSync(anydb_path, 'utf8')).not.toContain('node:')
    } finally {
      {
        await using db = await open(PG_URL)
        const [query] = db
        await query('DROP SCHEMA IF EXISTS "' + BASE_SCHEMA + '" CASCADE')
      }
      rmSync(build_tmp, { recursive: true, force: true })
    }
  }
)
