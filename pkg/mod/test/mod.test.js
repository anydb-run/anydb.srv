import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import open from '@anydb.run/pg/sql'
import appGenerate from '@anydb.run/gen/emit.js'
import { schemaSync } from '@anydb.run/gen/upgrade.js'
import { TLS_OFF } from '@anydb.run/smtp/const'
import { DEV_ENV_ID, DEV_ID, DEV_SET_COOKIE, deviceResolve } from '../device/src/extract.js'
import { EVT_OPT_UID, evtKindId, evtList } from '../evt/src/log.js'
import { captchaConsume, captchaIssue, captchaVerify } from '../captcha/src/guard.js'
import { wasmCreate } from '../captcha/src/wasm.js'
import wasmBytesLoad from '../captcha/src/wasmBytes.js'
import { bytesToHashB64 } from '../file/src/s3Sign.js'
import { fileConfirm, filePresign } from '../file/src/service.js'
import { logoGet, logoSet } from '../logo/src/service.js'
import { logoUrl } from '../logo/src/url.js'
import { smtpAdd, smtpList, smtpSeed, smtpTplSet } from '../smtp/src/service.js'
import { EMAIL, NOT_REGISTERED, REJECTED, RESET, SIGNUP } from '../auth/src/const.js'
import { mailSendSet } from '../auth/src/mail.js'
import {
  authLogin,
  authReset,
  authSignup,
  codeSend,
  contactPromote,
  contactRemove,
  contactSave,
  userNameSet,
  userPasswordSet,
  userProfile
} from '../auth/src/service.js'
import {
  sessionExit,
  sessionExitAll,
  sessionForget,
  sessionList,
  sessionSelect,
  uidResolve
} from '../auth/src/session.js'
import {
  HOST_MOD_SET,
  HOST_SCHEMA,
  HOST_STATUS,
  hostCacheClear,
  hostResolve
} from '../site/src/hostRoute.js'
import { siteGroupInit, siteRoleCreate, siteRoleReset, siteRoleRevoke } from '../site/src/pgRole.js'
import {
  siteCreate,
  siteHostAdd,
  siteHostRm,
  siteList,
  siteModSet,
  siteRm,
  siteSmtpAdd,
  siteSmtpList,
  siteSmtpRm,
  siteSmtpTplList,
  siteSmtpTplRm,
  siteSmtpTplSet,
  siteSmtpUpdate,
  siteUpdate
} from '../site/src/service.js'

const PG_URL = process.env.MOD_TEST_PG_URL,
  pgTest = PG_URL ? test : test.skip,
  MOD_ROOT = resolve(import.meta.dirname, '..'),
  ALL_MOD_LI = [
    resolve(MOD_ROOT, 'device'),
    resolve(MOD_ROOT, 'evt'),
    resolve(MOD_ROOT, 'captcha'),
    resolve(MOD_ROOT, 'smtp'),
    resolve(MOD_ROOT, 'file'),
    resolve(MOD_ROOT, 'logo'),
    resolve(MOD_ROOT, 'auth'),
    resolve(MOD_ROOT, 'site')
  ],
  cookiePair = (set_cookie) => (set_cookie ? set_cookie.split(';')[0] : ''),
  mockSmtpCreate = async (expect_user, expect_pass) => {
    const mail_li = [],
      srv = createNetServer((sock) => {
        let buf = '',
          in_data = false,
          rec = { from: '', to_li: [], data: '' }
        const send = (line) => sock.write(line + '\r\n')
        sock.on('data', (chunk) => {
          buf += chunk.toString('utf8')
          if (in_data) {
            const end = buf.indexOf('\r\n.\r\n')
            if (end === -1) return
            rec.data = buf.slice(0, end)
            buf = buf.slice(end + 5)
            in_data = false
            mail_li.push(rec)
            rec = { from: '', to_li: [], data: '' }
            send('250 OK')
            return
          }
          let idx
          while ((idx = buf.indexOf('\r\n')) !== -1) {
            const line = buf.slice(0, idx)
            buf = buf.slice(idx + 2)
            const upper = line.toUpperCase()
            if (upper.startsWith('EHLO ') || upper.startsWith('HELO ')) {
              send('250-mock.local')
              send('250 AUTH PLAIN')
            } else if (upper.startsWith('AUTH PLAIN ')) {
              const decoded = Buffer.from(line.slice(11).trim(), 'base64').toString('utf8'),
                [, user, pwd] = decoded.split('\0')
              if (user === expect_user && pwd === expect_pass) send('235 OK')
              else send('535 Auth failed')
            } else if (upper.startsWith('MAIL FROM:')) {
              rec.from = line.slice(10).trim()
              send('250 OK')
            } else if (upper.startsWith('RCPT TO:')) {
              rec.to_li.push(line.slice(8).trim())
              send('250 OK')
            } else if (upper === 'DATA') {
              in_data = true
              send('354 Go')
              break
            } else if (upper === 'QUIT') {
              send('221 Bye')
              sock.end()
            } else send('500 Unknown')
          }
        })
        send('220 mock.local ESMTP')
      })
    await new Promise((done) => srv.listen(0, '127.0.0.1', done))
    return [srv.address().port, mail_li, () => new Promise((done) => srv.close(done))]
  }

pgTest(
  'all 8 modules generate, migrate, isolate, audit, upload, crop, smtp, auth, and host-route on real PG',
  async () => {
    const work_dir = mkdtempSync(join(tmpdir(), 'anydb-mod-e2e-')),
      base = 'mod_base',
      sent_li = [],
      [smtp_port, smtp_mail_li, smtpStop] = await mockSmtpCreate('ak_mod', 'sk_mod')
    mailSendSet((kind, target, purpose, code) => {
      sent_li.push([kind, target, purpose, code])
    })

    // Start lightweight local S3 mock supporting PUT and HEAD.
    const store = new Map(),
      s3 = createServer(async (req, res) => {
        const key = new URL(req.url, 'http://127.0.0.1').pathname
        if (req.method === 'PUT') {
          const chunk_li = []
          for await (const chunk of req) chunk_li.push(chunk)
          store.set(key, new Uint8Array(Buffer.concat(chunk_li)))
          res.writeHead(200).end()
          return
        }
        if (req.method === 'HEAD') {
          const data = store.get(key)
          if (!data) {
            res.writeHead(404).end()
            return
          }
          res.writeHead(200, { 'content-length': String(data.length) }).end()
          return
        }
        res.writeHead(405).end()
      })
    await new Promise((done) => s3.listen(0, '127.0.0.1', done))
    const s3_cfg = ['http://127.0.0.1:' + s3.address().port, 'us-east-1', 'srv', 'ak', 'sk']

    try {
      writeFileSync(
        join(work_dir, 'package.json'),
        JSON.stringify({ name: 'mod-e2e', type: 'module' })
      )
      writeFileSync(
        join(work_dir, 'mod.js'),
        'export const SCHEMA = ' +
          JSON.stringify(base) +
          ',\n  BASE = ' +
          JSON.stringify(ALL_MOD_LI) +
          ',\n  SITE = ' +
          JSON.stringify(ALL_MOD_LI) +
          '\n'
      )

      const [gen_base, mod_order_li, , out_file_li] = await appGenerate(work_dir)
      expect(gen_base).toBe(base)
      expect(mod_order_li.length).toBe(8)
      expect(out_file_li.some((f) => f.endsWith('/router.js'))).toBe(true)
      expect(out_file_li.some((f) => f.endsWith('/mail.js'))).toBe(true)

      const mod_map = (await import(pathToFileURL(join(work_dir, 'gen/mod_map.js')).href)).default,
        mail_tpl_map = (await import(pathToFileURL(join(work_dir, 'gen/mail.js')).href)).default

      await using db = await open(PG_URL)
      const [query] = db,
        [[db_name]] = await query('SELECT current_database()')
      await query('DROP SCHEMA IF EXISTS ' + base + ' CASCADE')
      await schemaSync(
        query,
        base,
        base,
        ['device', 'evt', 'captcha', 'smtp', 'file', 'logo', 'auth', 'site'],
        mod_map
      )

      // 1. device + evt: 10 same-env requests write only 1 device_env row.
      const req1 = new Request('https://platform.anydb.local/', {
          headers: {
            'user-agent': 'TestBrowser/1.0',
            'x-real-ip': '203.0.113.10',
            'accept-language': 'zh-CN',
            'x-tz': 'Asia/Shanghai'
          }
        }),
        dev_first = await deviceResolve(query, base, req1),
        dev_id = dev_first[DEV_ID],
        env_id1 = dev_first[DEV_ENV_ID],
        dt_cookie = cookiePair(dev_first[DEV_SET_COOKIE])
      expect(dt_cookie.startsWith('dt=')).toBe(true)
      for (let i = 0; i < 9; ++i) {
        const again = await deviceResolve(
          query,
          base,
          new Request('https://platform.anydb.local/', {
            headers: {
              cookie: dt_cookie,
              'user-agent': 'TestBrowser/1.0',
              'x-real-ip': '203.0.113.10',
              'accept-language': 'zh-CN',
              'x-tz': 'Asia/Shanghai'
            }
          })
        )
        expect(again[DEV_ID]).toBe(dev_id)
        expect(again[DEV_ENV_ID]).toBe(env_id1)
        expect(again[DEV_SET_COOKIE]).toBe('')
      }
      const [[env_cnt1]] = await query(
        'SELECT count(*)::text FROM "' + base + '".device_env WHERE device_id = $1::u64',
        [dev_id],
        [[0, Number]]
      )
      expect(env_cnt1).toBe(1)

      // Changing IP appends a second device_env row.
      const dev_ip2 = await deviceResolve(
        query,
        base,
        new Request('https://platform.anydb.local/', {
          headers: {
            cookie: dt_cookie,
            'user-agent': 'TestBrowser/1.0',
            'x-real-ip': '198.51.100.22',
            'accept-language': 'zh-CN',
            'x-tz': 'Asia/Shanghai'
          }
        })
      )
      expect(dev_ip2[DEV_ENV_ID]).not.toBe(env_id1)

      // 2. captcha: two independent WASM instances verify stateless challenge + token consume.
      const wasm_bytes = await wasmBytesLoad(),
        [build_a] = await wasmCreate(wasm_bytes),
        [, verify_b] = await wasmCreate(wasm_bytes),
        issue_res = await captchaIssue(query, base, dev_id, build_a)
      expect(issue_res.status).toBe(200)
      const cap_packet = new Uint8Array(await issue_res.arrayBuffer())
      expect(cap_packet.length).toBe(14616)

      // Too fast / invalid answer is rejected and consumes the issue (atomic anti-replay).
      const fake_ans = new Uint8Array(32)
      fake_ans.set(cap_packet.subarray(0, 16), 0)
      const bad_v1 = await captchaVerify(
        query,
        base,
        dev_id,
        new Request('https://platform.anydb.local/captcha/verify', {
          method: 'POST',
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': String(fake_ans.length)
          },
          body: fake_ans
        }),
        verify_b
      )
      expect(bad_v1.status).toBe(422)

      // Missing token returns [false, clear_cookie].
      const [cap_miss] = await captchaConsume(
        query,
        base,
        dev_id,
        new Request('https://platform.anydb.local/auth/code/send')
      )
      expect(cap_miss).toBe(false)

      // Insert a valid token and verify single-use consumption.
      const tok_bytes = crypto.getRandomValues(new Uint8Array(32)),
        tok_b64 = tok_bytes.toBase64({
          alphabet: 'base64url',
          omitPadding: true
        })
      await query(
        'INSERT INTO "' +
          base +
          '".captcha_token (token, device_id, expire_ts) VALUES ($1::hash32, $2::u64, (FLOOR(EXTRACT(EPOCH FROM clock_timestamp()))::BIGINT + 120)::u64)',
        [tok_bytes, dev_id]
      )
      const tok_req = () =>
        new Request('https://platform.anydb.local/auth/code/send', {
          headers: { cookie: 'cap=' + tok_b64 }
        })
      expect((await captchaConsume(query, base, dev_id, tok_req()))[0]).toBe(true)
      expect((await captchaConsume(query, base, dev_id, tok_req()))[0]).toBe(false)

      // 3. auth: signup, multi-account switch, reset password, profile & contacts.
      expect(await codeSend(query, base, EMAIL, 'Alice@Example.com', SIGNUP)).toBe(1)
      const signup_code = sent_li[sent_li.length - 1][3],
        alice_res = await authSignup(
          query,
          base,
          dev_id,
          env_id1,
          EMAIL,
          'Alice@Example.com',
          'Alice',
          'secret123',
          signup_code
        )
      expect(alice_res[1]).toBe('Alice')
      const alice_uid = BigInt(alice_res[0])
      expect(await uidResolve(query, base, dev_id)).toBe(alice_uid)

      expect(await authLogin(query, base, dev_id, env_id1, EMAIL, 'nobody@example.com', 'x')).toBe(
        NOT_REGISTERED
      )
      expect(
        await authLogin(query, base, dev_id, env_id1, EMAIL, 'alice@example.com', 'wrong')
      ).toBe(REJECTED)

      // Register second account Bob on same device and switch back to Alice.
      await codeSend(query, base, EMAIL, 'bob@example.com', SIGNUP)
      const bob_res = await authSignup(
          query,
          base,
          dev_id,
          env_id1,
          EMAIL,
          'bob@example.com',
          'Bob',
          'bobpass123',
          sent_li[sent_li.length - 1][3]
        ),
        bob_uid = BigInt(bob_res[0])
      expect(await uidResolve(query, base, dev_id)).toBe(bob_uid)
      expect((await sessionList(query, base, dev_id)).length).toBe(2)

      await sessionSelect(query, base, dev_id, env_id1, alice_uid)
      expect(await uidResolve(query, base, dev_id)).toBe(alice_uid)
      await sessionExit(query, base, dev_id, env_id1, bob_uid)
      await sessionForget(query, base, dev_id, bob_uid)
      expect((await sessionList(query, base, dev_id)).length).toBe(1)

      // Password reset and UserConf updates.
      await codeSend(query, base, EMAIL, 'alice@example.com', RESET)
      expect(
        await authReset(
          query,
          base,
          env_id1,
          EMAIL,
          'alice@example.com',
          'newpass456',
          sent_li[sent_li.length - 1][3]
        )
      ).toBe(1)
      expect(
        (await authLogin(query, base, dev_id, env_id1, EMAIL, 'alice@example.com', 'newpass456'))[1]
      ).toBe('Alice')
      await userNameSet(query, base, alice_uid, env_id1, 'Alice2')
      await userPasswordSet(query, base, alice_uid, env_id1, 'newpass456', 'final789')
      await codeSend(query, base, EMAIL, 'alice-alt@example.com', SIGNUP)
      await contactSave(
        query,
        base,
        alice_uid,
        env_id1,
        EMAIL,
        '',
        'alice-alt@example.com',
        sent_li[sent_li.length - 1][3]
      )
      await contactPromote(query, base, alice_uid, env_id1, EMAIL, 'alice-alt@example.com')
      expect(await contactRemove(query, base, alice_uid, env_id1, EMAIL, 'alice@example.com')).toBe(
        1
      )
      const prof = await userProfile(query, base, alice_uid, null)
      expect(prof[0]).toBe('Alice2')
      expect(prof[1]).toEqual([['alice-alt@example.com', true]])
      expect(prof[4]).toBe(true)

      // Verify evt logs never contain plaintext passwords or codes.
      const logs = await evtList(query, base, [[EVT_OPT_UID, alice_uid]])
      expect(logs.length).toBeGreaterThan(3)
      const log_blob = JSON.stringify(logs, (_, v) => (typeof v === 'bigint' ? String(v) : v))
      expect(log_blob).not.toContain('secret123')
      expect(log_blob).not.toContain('newpass456')
      expect(log_blob).not.toContain('final789')
      expect(log_blob).not.toContain(signup_code)

      // 4. file + logo: presign, upload to S3 mock, confirm, quota trigger, instant dedup, crop update.
      const img_bytes = new Uint8Array(1024).fill(7),
        digest = new Uint8Array(await crypto.subtle.digest('SHA-256', img_bytes)),
        hash_b64 = bytesToHashB64(digest),
        [p_state, put_url] = await filePresign(
          query,
          base,
          s3_cfg,
          alice_uid,
          env_id1,
          hash_b64,
          img_bytes.length,
          'image/png'
        )
      expect(p_state).toBe(0)
      const put_res = await fetch(put_url, {
        method: 'PUT',
        headers: { 'content-type': 'image/png' },
        body: img_bytes
      })
      expect(put_res.status).toBe(200)
      await fileConfirm(query, base, s3_cfg, alice_uid, env_id1, hash_b64)
      const [[used1]] = await query(
        'SELECT used_bytes::text FROM "' + base + '".file_quota WHERE uid = $1::u64',
        [alice_uid],
        [[0, BigInt]]
      )
      expect(used1).toBe(1024n)

      // Second upload with same hash takes instant dedup branch.
      const [p_state2] = await filePresign(
        query,
        base,
        s3_cfg,
        alice_uid,
        env_id1,
        hash_b64,
        img_bytes.length,
        'image/png'
      )
      expect(p_state2).toBe(1)

      await logoSet(query, base, alice_uid, env_id1, hash_b64, 10, 20, 300)
      expect(await logoGet(query, base, alice_uid)).toEqual([hash_b64, 10, 20, 300])
      // Re-crop updates coordinates without re-uploading.
      await logoSet(query, base, alice_uid, env_id1, hash_b64, 40, 50, 256)
      expect(await logoGet(query, base, alice_uid)).toEqual([hash_b64, 40, 50, 256])
      expect(logoUrl('http://127.0.0.1:49002', hash_b64, 40, 50, 256, 128)).toBe(
        'http://127.0.0.1:49002/img/' + hash_b64 + '/40-50-256/128.avif'
      )
      expect(() => logoUrl('http://127.0.0.1:49002', hash_b64, 0, 0, 256, 137)).toThrow(
        'Unsupported logo width'
      )

      // 5. site: create two isolated tenant sites with different enabled modules & hosts.
      await expect(
        siteCreate(query, base, alice_uid, env_id1, 'NoSMTP', ['n.anydb.local'], ['auth'], mod_map)
      ).rejects.toThrow('SMTP configuration is required')

      const smtp_cfg_a = [
          '127.0.0.1',
          smtp_port,
          TLS_OFF,
          'ak_mod',
          'sk_mod',
          'sitea@example.com',
          'Site A'
        ],
        [site_a_id, schema_a] = await siteCreate(
          query,
          base,
          alice_uid,
          env_id1,
          'Site A',
          ['a.anydb.local', 'a-alt.anydb.local'],
          ['auth', 'logo'],
          mod_map,
          [smtp_cfg_a]
        ),
        [site_b_id, schema_b] = await siteCreate(
          query,
          base,
          alice_uid,
          env_id1,
          'Site B',
          ['b.anydb.local'],
          ['evt'],
          mod_map
        )
      expect(await siteList(query, base, alice_uid)).toHaveLength(2)

      // Test real SMTP delivery via mod/smtp failover + custom smtp_tpl override.
      await smtpSeed(query, base, alice_uid, env_id1, [
        ['127.0.0.1', smtp_port, TLS_OFF, 'bad_user', 'bad_pass', 'bad@example.com', 'Bad'],
        ['127.0.0.1', smtp_port, TLS_OFF, 'ak_mod', 'sk_mod', 'base@example.com', 'Base']
      ])
      expect((await smtpList(query, base)).length).toBe(2)
      expect((await smtpList(query, base))[1][5]).toBe(true)
      mailSendSet(null)
      await codeSend(
        query,
        base,
        EMAIL,
        'real@example.com',
        SIGNUP,
        'main.example.com',
        'zh-CN',
        mail_tpl_map
      )
      expect(smtp_mail_li.length).toBe(1)
      expect(smtp_mail_li[0].from).toBe('<base@example.com>')
      const html_part =
          smtp_mail_li[0].data.split('Content-Type: text/html; charset=UTF-8')[1] ?? '',
        html_b64 = (html_part.split('\r\n\r\n')[1] ?? '').split('\r\n--')[0].replaceAll('\r\n', ''),
        html_decoded = Buffer.from(html_b64, 'base64').toString('utf8')
      expect(html_decoded).toContain('border:2px solid #000')
      expect(html_decoded).toContain('<a href="https://main.example.com"')

      // Custom template override in site A takes precedence over system template.
      await smtpTplSet(
        query,
        schema_a,
        alice_uid,
        null,
        'auth.signup',
        'en',
        'Custom [${host}] ${code}',
        'Code: **${code}**'
      )
      await codeSend(
        query,
        schema_a,
        EMAIL,
        'en@example.com',
        SIGNUP,
        'sitea.example.com',
        'en-US',
        mail_tpl_map
      )
      expect(smtp_mail_li.length).toBe(2)
      expect(smtp_mail_li[1].from).toBe('<sitea@example.com>')

      // Site SMTP & template owner-guarded CRUD.
      const site_a_smtp_li = await siteSmtpList(query, base, alice_uid, site_a_id)
      expect(site_a_smtp_li.length).toBe(1)
      const added_smtp_id = await siteSmtpAdd(
        query,
        base,
        alice_uid,
        env_id1,
        site_a_id,
        '127.0.0.1',
        smtp_port,
        TLS_OFF,
        'ak_mod',
        'sk_mod',
        'backup@example.com',
        'Backup',
        5,
        true
      )
      await siteSmtpUpdate(
        query,
        base,
        alice_uid,
        env_id1,
        site_a_id,
        added_smtp_id,
        '127.0.0.1',
        smtp_port,
        TLS_OFF,
        'ak_mod',
        null,
        'backup2@example.com',
        'Backup2',
        6,
        true
      )
      await expect(siteSmtpList(query, base, bob_uid, site_a_id)).rejects.toThrow('forbidden')
      await siteSmtpRm(query, base, alice_uid, env_id1, site_a_id, added_smtp_id)
      const [custom_tpl_li, sys_tpl_li] = await siteSmtpTplList(
        query,
        base,
        alice_uid,
        site_a_id,
        mail_tpl_map
      )
      expect(custom_tpl_li.length).toBe(1)
      const sys_key_li = sys_tpl_li.map(([k]) => k)
      expect(sys_key_li).toContain('auth.signup')
      expect(sys_key_li).toContain('auth.reset')
      expect(sys_key_li).toContain('auth.bind')
      await siteSmtpTplSet(
        query,
        base,
        alice_uid,
        env_id1,
        site_a_id,
        'auth.signup',
        'zh',
        '自定义 [${host}] ${code}',
        '验证码 **${code}**'
      )
      await siteSmtpTplRm(query, base, alice_uid, env_id1, site_a_id, 'auth.signup', 'zh')
      await smtpAdd(
        query,
        base,
        alice_uid,
        env_id1,
        '127.0.0.1',
        smtp_port,
        TLS_OFF,
        'ak_mod',
        'sk_mod',
        'extra@example.com'
      )

      // Verify site B does not have auth tables.
      const [[b_auth]] = await query("SELECT to_regclass('" + schema_b + ".auth_user')::text")
      expect(b_auth).toBeNull()

      // hostRoute returns enabled mod sets and respects invalidation on disable/update.
      hostCacheClear()
      const resolved_a = await hostResolve(query, base, 'A.ANYDB.LOCAL:443')
      expect(resolved_a[HOST_SCHEMA]).toBe(schema_a)
      expect(resolved_a[HOST_STATUS]).toBe(1)
      expect(resolved_a[HOST_MOD_SET].has('auth')).toBe(true)
      expect(resolved_a[HOST_MOD_SET].has('logo')).toBe(true)

      const resolved_b = await hostResolve(query, base, 'b.anydb.local')
      expect(resolved_b[HOST_MOD_SET].has('auth')).toBe(false)

      // Online enable auth on site B incrementally.
      await siteModSet(query, base, alice_uid, env_id1, site_b_id, 'auth', true, mod_map)
      expect((await hostResolve(query, base, 'b.anydb.local'))[HOST_MOD_SET].has('auth')).toBe(true)
      const [[b_auth_after]] = await query("SELECT to_regclass('" + schema_b + ".auth_user')::text")
      expect(b_auth_after).toBe(schema_b + '.auth_user')

      // Disable auth on site B keeps table but blocks module gate.
      await siteModSet(query, base, alice_uid, env_id1, site_b_id, 'auth', false, mod_map)
      expect((await hostResolve(query, base, 'b.anydb.local'))[HOST_MOD_SET].has('auth')).toBe(
        false
      )

      // Two tenant schemas share one base_schema.agent row for the same UA.
      await deviceResolve(
        query,
        schema_a,
        new Request('https://a.anydb.local/', {
          headers: {
            'user-agent': 'SharedUA/9.0',
            'x-real-ip': '10.0.0.1'
          }
        })
      )
      await deviceResolve(
        query,
        schema_b,
        new Request('https://b.anydb.local/', {
          headers: {
            'user-agent': 'SharedUA/9.0',
            'x-real-ip': '10.0.0.2'
          }
        })
      )
      const [[shared_ua_cnt]] = await query(
        'SELECT count(*)::text FROM "' + base + '".agent WHERE val = $1',
        ['SharedUA/9.0'],
        [[0, Number]]
      )
      expect(shared_ua_cnt).toBe(1)

      // Ownership guard forbids foreign user updates.
      await expect(
        siteUpdate(query, base, bob_uid, env_id1, site_a_id, 'hacked', 0)
      ).rejects.toThrow('forbidden')

      await siteHostAdd(query, base, alice_uid, env_id1, site_a_id, 'a3.anydb.local')
      await siteHostRm(query, base, alice_uid, env_id1, site_a_id, 'a-alt.anydb.local')
      await siteUpdate(query, base, alice_uid, env_id1, site_a_id, 'Site A Renamed', 0)
      expect((await hostResolve(query, base, 'a.anydb.local'))[HOST_STATUS]).toBe(0)

      // External PG roles (_ro / _rw) isolation check on site A.
      await siteGroupInit(query, schema_a, base)
      const [ro_role, ro_pwd] = await siteRoleCreate(
          query,
          base,
          db_name,
          site_a_id,
          schema_a,
          alice_uid,
          env_id1,
          false
        ),
        [rw_role, rw_pwd] = await siteRoleCreate(
          query,
          base,
          db_name,
          site_a_id,
          schema_a,
          alice_uid,
          env_id1,
          true
        ),
        roleUrl = (user, pwd) => {
          const u = new URL(PG_URL)
          u.username = user
          u.password = pwd
          return u.href
        }
      {
        await using rw_db = await open(roleUrl(rw_role, rw_pwd))
        const [rq] = rw_db
        await rq('INSERT INTO evt (kind_id, val) VALUES ($1::u64, $2::jsonb)', [
          await evtKindId(query, base, 'test.ro.check'),
          '{"ok":true}'
        ])
      }
      {
        await using ro_db = await open(roleUrl(ro_role, ro_pwd))
        const [oq] = ro_db,
          rows = await oq('SELECT val FROM evt')
        expect(rows.length).toBeGreaterThan(0)
        await expect(oq('DELETE FROM evt')).rejects.toThrow()
      }
      await siteRoleReset(query, base, site_a_id, alice_uid, env_id1, ro_role)
      await siteRoleRevoke(query, base, db_name, site_a_id, alice_uid, env_id1, ro_role)
      await siteRoleRevoke(query, base, db_name, site_a_id, alice_uid, env_id1, rw_role)

      // Remove sites and verify schemas & site_mod entries are dropped.
      await siteRm(query, base, alice_uid, env_id1, site_a_id)
      await siteRm(query, base, alice_uid, env_id1, site_b_id)
      const [[gone_a]] = await query("SELECT to_regclass('" + schema_a + ".evt')::text")
      expect(gone_a).toBeNull()
      await query(
        'REVOKE ALL ON TABLE "' +
          base +
          '".evt_kind FROM "' +
          schema_a +
          '_ro", "' +
          schema_a +
          '_rw"'
      )
      await query(
        'REVOKE ALL ON TABLE "' + base + '".agent FROM "' + schema_a + '_ro", "' + schema_a + '_rw"'
      )
      await query(
        'REVOKE ALL ON SCHEMA "' + base + '" FROM "' + schema_a + '_ro", "' + schema_a + '_rw"'
      )
      await query('DROP ROLE IF EXISTS "' + schema_a + '_ro"')
      await query('DROP ROLE IF EXISTS "' + schema_a + '_rw"')
      await sessionExitAll(query, base, dev_id, env_id1)
      expect(await uidResolve(query, base, dev_id)).toBe(0n)
      await query('DROP SCHEMA IF EXISTS ' + base + ' CASCADE')
    } finally {
      s3.closeAllConnections?.()
      await new Promise((done) => s3.close(done))
      await smtpStop()
      rmSync(work_dir, { recursive: true, force: true })
    }
  }
)
