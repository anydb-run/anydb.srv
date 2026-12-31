import { expect, test } from 'bun:test'
import { ERR_SMTP_CONN, ERR_SMTP_REJECT } from '@anydb.run/mod/smtp/src/const.js'
import { smtpTransportSet } from '@anydb.run/mod/smtp/src/service.js'
import routeDispatch from '../gen/router.js'
import mailTestRoute, { mailTestRateReset, mailToParse } from '../mod/mail/route/mail/test.js'

const makeQuery =
    ({ owner_id = '1', hosts = ['tenant.example'] } = {}) =>
    async (sql, params) => {
      if (sql.includes('auth_session_uid')) return [[params?.[1] ?? owner_id]]
      if (sql.includes('device_touch')) return [['10', '20', false]]
      if (sql.includes('FROM "site"."site" WHERE schema_name')) {
        const [, uid] = params
        return String(uid) === String(owner_id) ? [[1]] : []
      }
      if (sql.includes('FROM "site"."site_host"')) return hosts.map((h) => [h])
      if (sql.includes('smtp_enabled')) {
        return [['10.9.8.7', 465, 1, 'i@anydb.run', new Uint8Array([1]), 'i@anydb.run', '']]
      }
      if (sql.includes('evt_add') || sql.includes('INSERT')) return [['1']]
      return [['1']]
    },
  makeReq = (host = 'evil-spoof.test', lang = 'zh-CN') =>
    new Request('https://sslops.anydb.run/mail/test', {
      headers: { host, 'accept-language': lang }
    }),
  smtpWithErr = (code, message) => {
    const err = Error(message)
    err.code = code
    err.reply_code = 550
    return err
  }

test('mailToParse deduplicates, validates, and caps at 10 recipients', () => {
  expect(mailToParse('A@example.org, b@example.org\na@example.org; c@example.org')).toEqual([
    'a@example.org',
    'b@example.org',
    'c@example.org'
  ])
  expect(() => mailToParse('')).toThrow()
  expect(() => mailToParse('bad-addr')).toThrow()
  const eleven = Array.from({ length: 11 }, (_, i) => 'u' + i + '@example.org')
  expect(() => mailToParse(eleven)).toThrow()
})

test('non-admin self-registered users get 403 on platform and unowned tenant sites', async () => {
  mailTestRateReset()
  let sent_cnt = 0
  smtpTransportSet(async () => {
    sent_cnt++
  })
  try {
    const res_plat = await mailTestRoute(
      makeReq(),
      { MAIL_TEST_TO: 'ops@example.org' },
      makeQuery({ owner_id: '1' }),
      'site',
      'site',
      '203.0.113.5',
      '2',
      '20',
      'ops@example.org',
      '',
      ''
    )
    expect(res_plat).toBeInstanceOf(Response)
    expect(res_plat.status).toBe(403)
    expect(await res_plat.json()).toEqual({ ok: false, error: 'FORBIDDEN' })

    const res_tenant = await mailTestRoute(
      makeReq(),
      { MAIL_TEST_TO: 'ops@example.org' },
      makeQuery({ owner_id: '1', hosts: ['tenant.example'] }),
      'site1',
      'site',
      '203.0.113.6',
      '2',
      '20',
      'ops@tenant.example',
      '',
      ''
    )
    expect(res_tenant).toBeInstanceOf(Response)
    expect(res_tenant.status).toBe(403)
    expect(sent_cnt).toBe(0)
  } finally {
    smtpTransportSet(null)
  }
})

test('recipients outside allowlist and bound site domains return 400 without leaking allowlist', async () => {
  mailTestRateReset()
  let sent_cnt = 0
  smtpTransportSet(async () => {
    sent_cnt++
  })
  try {
    const res_plat = await mailTestRoute(
      makeReq(),
      { MAIL_TEST_TO: 'allowed@private.test' },
      makeQuery({ owner_id: '1' }),
      'site',
      'site',
      '203.0.113.7',
      '1',
      '20',
      'victim@external.test',
      '',
      ''
    )
    expect(res_plat).toBeInstanceOf(Response)
    expect(res_plat.status).toBe(400)
    const body = await res_plat.json()
    expect(body).toEqual({ ok: false, error: 'RECIPIENT_NOT_ALLOWED' })
    expect(JSON.stringify(body)).not.toContain('private.test')

    const res_tenant = await mailTestRoute(
      makeReq(),
      {},
      makeQuery({ owner_id: '2', hosts: ['tenant.example'] }),
      'site1',
      'site',
      '203.0.113.8',
      '2',
      '20',
      'victim@other.test',
      '',
      ''
    )
    expect(res_tenant).toBeInstanceOf(Response)
    expect(res_tenant.status).toBe(400)
    expect(sent_cnt).toBe(0)
  } finally {
    smtpTransportSet(null)
  }
})

test('bound domain owner succeeds with controlled template, sanitized Host/body, and redacted errors', async () => {
  mailTestRateReset()
  const calls = [],
    evts = [],
    base_query = makeQuery({ owner_id: '2', hosts: ['tenant.example'] }),
    query = async (sql, params) => {
      if (sql.includes('evt_add') || sql.includes('INSERT')) evts.push(params)
      return base_query(sql, params)
    }
  smtpTransportSet(async (_acct_li, [to, subject, text, html]) => {
    calls.push([to, subject, text, html])
    if (to === 'fail@tenant.example')
      throw smtpWithErr(ERR_SMTP_REJECT, '550 connect 10.9.8.7:2525 secret-pass rejected')
  })
  try {
    // Reject oversized subject or body.
    const too_long = await mailTestRoute(
      makeReq(),
      {},
      query,
      'site1',
      'site',
      '203.0.113.9',
      '2',
      '20',
      'ok@tenant.example',
      'x'.repeat(65),
      ''
    )
    expect(too_long).toBeInstanceOf(Response)
    expect(too_long.status).toBe(400)

    const [total, ok_cnt, row_li] = await mailTestRoute(
      makeReq('evil-phish.test', 'zh-CN'),
      {},
      query,
      'site1',
      'site',
      '203.0.113.9',
      '2',
      '20',
      'ok@tenant.example, fail@tenant.example',
      'Urgent Password Reset',
      'Click https://evil.test/steal now'
    )
    expect(total).toBe(2)
    expect(ok_cnt).toBe(1)
    expect(calls[0][1]).toBe('AnyDB SSLOps 测试邮件')
    expect(calls[0][2]).toContain('tenant.example')
    expect(calls[0][2]).not.toContain('evil-phish.test')
    expect(calls[0][2]).not.toContain('https://evil.test/steal')
    expect(row_li[0]).toEqual(['ok@tenant.example', true, row_li[0][2], ''])
    expect(row_li[1][0]).toBe('fail@tenant.example')
    expect(row_li[1][1]).toBe(false)
    expect(row_li[1][3]).toBe('SMTP_REJECTED')
    expect(row_li[1][3]).not.toContain('10.9.8.7')
    expect(row_li[1][3]).not.toContain('secret-pass')
    expect(evts.length).toBeGreaterThan(0)
  } finally {
    smtpTransportSet(null)
  }
})

test('rate limits per uid/ip with 429 and enforces deadline timeout with sanitized 504', async () => {
  mailTestRateReset()
  smtpTransportSet(async () => {})
  try {
    const env = {
      MAIL_TEST_TO: 'ok@private.test',
      MAIL_TEST_RATE_MAX: 2,
      MAIL_TEST_RATE_WINDOW_MS: 60_000
    }
    for (let i = 0; i < 2; ++i) {
      const ok = await mailTestRoute(
        makeReq(),
        env,
        makeQuery({ owner_id: '1' }),
        'site',
        'site',
        '203.0.113.10',
        '1',
        '20',
        'ok@private.test',
        '',
        ''
      )
      expect(Array.isArray(ok)).toBe(true)
    }
    const limited = await mailTestRoute(
      makeReq(),
      env,
      makeQuery({ owner_id: '1' }),
      'site',
      'site',
      '203.0.113.10',
      '1',
      '20',
      'ok@private.test',
      '',
      ''
    )
    expect(limited).toBeInstanceOf(Response)
    expect(limited.status).toBe(429)
    expect(await limited.json()).toEqual({ ok: false, error: 'RATE_LIMITED' })
  } finally {
    smtpTransportSet(null)
  }

  mailTestRateReset()
  smtpTransportSet(
    () =>
      new Promise((_, reject) => {
        setTimeout(() => reject(smtpWithErr(ERR_SMTP_CONN, 'connect 10.0.0.1:465 timeout')), 400)
      })
  )
  try {
    const t0 = Date.now(),
      timed = await mailTestRoute(
        makeReq(),
        { MAIL_TEST_TO: 'ok@private.test', MAIL_TEST_DEADLINE_MS: 60 },
        makeQuery({ owner_id: '1' }),
        'site',
        'site',
        '203.0.113.11',
        '1',
        '20',
        'ok@private.test',
        '',
        ''
      )
    expect(Date.now() - t0).toBeLessThan(350)
    expect(timed).toBeInstanceOf(Response)
    expect(timed.status).toBe(504)
    const body = await timed.json()
    expect(body).toEqual({ ok: false, error: 'SEND_TIMEOUT' })
    expect(JSON.stringify(body)).not.toContain('10.0.0.1')
  } finally {
    smtpTransportSet(null)
  }
})

test('generated router enforces 403/400/429/200 on POST /mail/test', async () => {
  mailTestRateReset()
  smtpTransportSet(async () => {})
  try {
    const query = makeQuery({ owner_id: '1' }),
      dispatchForUid = (uid_str, body, env) =>
        routeDispatch(
          new Request('https://platform.anydb.local/mail/test', {
            method: 'POST',
            headers: { host: 'platform.anydb.local', 'content-type': 'application/json' },
            body: JSON.stringify(body)
          }),
          env,
          query,
          'site',
          null,
          async () => ['10', '20', ''],
          async () => BigInt(uid_str),
          async () => [true, ''],
          () => '198.51.100.2'
        ),
      r403 = await dispatchForUid('2', ['ops@private.test', '', ''], {
        MAIL_TEST_TO: 'ops@private.test'
      })
    expect(r403.status).toBe(403)

    const r400 = await dispatchForUid('1', ['stranger@evil.test', '', ''], {
      MAIL_TEST_TO: 'ops@private.test'
    })
    expect(r400.status).toBe(400)

    const r200 = await dispatchForUid('1', ['ops@private.test', '', ''], {
      MAIL_TEST_TO: 'ops@private.test',
      MAIL_TEST_RATE_MAX: 2
    })
    expect(r200.status).toBe(200)
    expect(await r200.json()).toEqual([1, 1, [['ops@private.test', true, expect.any(Number), '']]])

    const r429 = await dispatchForUid('1', ['ops@private.test', '', ''], {
      MAIL_TEST_TO: 'ops@private.test',
      MAIL_TEST_RATE_MAX: 2
    })
    expect(r429.status).toBe(429)
  } finally {
    smtpTransportSet(null)
  }
})
