import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { TLSSocket, createServer as createTlsServer } from 'node:tls'
import { rolldown } from 'rolldown'
import { SMTP_OPT_CA, TLS_OFF, TLS_ON, TLS_STARTTLS } from '../const.js'
import smtpSendTry from '../index.js'
import { dotStuff } from '../mime.js'

const DEC = new TextDecoder(),
  certGen = () => {
    const dir = mkdtempSync(join(tmpdir(), 'anydb-smtp-cert-')),
      key_path = join(dir, 'key.pem'),
      cert_path = join(dir, 'cert.pem')
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        key_path,
        '-out',
        cert_path,
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
        '-addext',
        'subjectAltName=IP:127.0.0.1'
      ],
      { stdio: 'ignore' }
    )
    return [dir, readFileSync(key_path), readFileSync(cert_path)]
  },
  mockSmtpStart = async (mode, key, cert, auth_mech, expect_user, expect_pass) => {
    const received_li = [],
      handleSocket = (raw_sock) => {
        let sock = raw_sock,
          buf = '',
          in_data = false,
          login_step = 0,
          login_user = '',
          rec = { mail_from: '', rcpt_li: [], auth: '', raw_data: '', upgraded: false }
        const send = (line) => sock.write(line + '\r\n'),
          ehloLines = () => {
            const cap_li = ['250-mock.local']
            if (mode === TLS_STARTTLS && !rec.upgraded) cap_li.push('250-STARTTLS')
            cap_li.push('250 AUTH ' + auth_mech)
            return cap_li
          },
          onData = (chunk) => {
            buf += chunk.toString('utf8')
            if (in_data) {
              const end = buf.indexOf('\r\n.\r\n')
              if (end === -1) return
              rec.raw_data = buf.slice(0, end)
              buf = buf.slice(end + 5)
              in_data = false
              received_li.push(rec)
              send('250 2.0.0 OK')
              return
            }
            let idx
            while ((idx = buf.indexOf('\r\n')) !== -1) {
              const line = buf.slice(0, idx)
              buf = buf.slice(idx + 2)
              if (login_step === 1) {
                login_user = Buffer.from(line, 'base64').toString('utf8')
                login_step = 2
                send('334 UGFzc3dvcmQ6')
                continue
              }
              if (login_step === 2) {
                const pwd = Buffer.from(line, 'base64').toString('utf8')
                login_step = 0
                if (login_user === expect_user && pwd === expect_pass) {
                  rec.auth = 'LOGIN:' + login_user
                  send('235 2.7.0 OK')
                } else {
                  send('535 5.7.8 Auth failed')
                }
                continue
              }
              const upper = line.toUpperCase()
              if (upper.startsWith('EHLO ') || upper.startsWith('HELO ')) {
                for (const l of ehloLines()) send(l)
              } else if (upper === 'STARTTLS') {
                send('220 2.0.0 Go ahead')
                sock.off('data', onData)
                rec.upgraded = true
                sock = new TLSSocket(raw_sock, { isServer: true, key, cert })
                sock.on('data', onData)
              } else if (upper.startsWith('AUTH PLAIN ')) {
                const decoded = Buffer.from(line.slice(11).trim(), 'base64').toString('utf8'),
                  [, user, pwd] = decoded.split('\0')
                if (user === expect_user && pwd === expect_pass) {
                  rec.auth = 'PLAIN:' + user
                  send('235 2.7.0 OK')
                } else {
                  send('535 5.7.8 Auth failed')
                }
              } else if (upper === 'AUTH LOGIN') {
                login_step = 1
                send('334 VXNlcm5hbWU6')
              } else if (upper.startsWith('MAIL FROM:')) {
                rec.mail_from = line.slice(10).trim()
                send('250 OK')
              } else if (upper.startsWith('RCPT TO:')) {
                rec.rcpt_li.push(line.slice(8).trim())
                send('250 OK')
              } else if (upper === 'DATA') {
                in_data = true
                send('354 End data with <CR><LF>.<CR><LF>')
                break
              } else if (upper === 'QUIT') {
                send('221 Bye')
                sock.end()
              } else {
                send('500 Unknown')
              }
            }
          }
        sock.on('data', onData)
        send('220 mock.local ESMTP')
      },
      srv =
        mode === TLS_ON
          ? createTlsServer({ key, cert }, handleSocket)
          : createNetServer(handleSocket)
    await new Promise((done) => srv.listen(0, '127.0.0.1', done))
    return [srv.address().port, received_li, () => new Promise((done) => srv.close(done))]
  }

test('dotStuff normalizes bare CR/LF and escapes leading dots', () => {
  const out = DEC.decode(dotStuff('.first\n.second\r.third\r\nplain'))
  expect(out).toBe('..first\r\n..second\r\n..third\r\nplain\r\n.\r\n')
})

test('plain TCP AUTH PLAIN supports separate account/sender and UTF-8 multipart', async () => {
  const [port, rec_li, stop] = await mockSmtpStart(
    TLS_OFF,
    null,
    null,
    'PLAIN',
    'ak_user',
    's3cr3t'
  )
  try {
    const [ok_idx] = await smtpSendTry(
      [
        [
          '127.0.0.1',
          port,
          TLS_OFF,
          'ak_user',
          new TextEncoder().encode('s3cr3t'),
          'no-reply@example.com',
          '测试发件人'
        ]
      ],
      ['to@example.com', '验证码 123456', '你好 123456', '<p>你好 <b>123456</b></p>']
    )
    expect(ok_idx).toBe(0)
    expect(rec_li.length).toBe(1)
    expect(rec_li[0].auth).toBe('PLAIN:ak_user')
    expect(rec_li[0].mail_from).toBe('<no-reply@example.com>')
    expect(rec_li[0].rcpt_li).toEqual(['<to@example.com>'])
    expect(rec_li[0].raw_data).toContain('multipart/alternative')
    expect(rec_li[0].raw_data).toContain('From: =?UTF-8?B?')
    expect(rec_li[0].raw_data).toContain('Subject: =?UTF-8?B?')
  } finally {
    await stop()
  }
})

test('implicit TLS (465 style) AUTH LOGIN and STARTTLS (587 style) work end-to-end', async () => {
  const [cert_dir, key, cert] = certGen(),
    [tls_port, tls_rec_li, tlsStop] = await mockSmtpStart(
      TLS_ON,
      key,
      cert,
      'LOGIN',
      'login_user',
      'login_pass'
    ),
    [st_port, st_rec_li, stStop] = await mockSmtpStart(
      TLS_STARTTLS,
      key,
      cert,
      'PLAIN',
      'st_user',
      'st_pass'
    )
  try {
    await smtpSendTry(
      [['127.0.0.1', tls_port, TLS_ON, 'login_user', 'login_pass', 'bot@example.com', 'Bot']],
      ['u@example.com', 'TLS Login', 'ok', '<p>ok</p>'],
      [[SMTP_OPT_CA, cert]]
    )
    expect(tls_rec_li[0].auth).toBe('LOGIN:login_user')

    await smtpSendTry(
      [['127.0.0.1', st_port, TLS_STARTTLS, 'st_user', 'st_pass', 'bot@example.com', '']],
      ['u@example.com', 'STARTTLS', 'line1\n.line2', ''],
      [[SMTP_OPT_CA, cert]]
    )
    expect(st_rec_li[0].upgraded).toBe(true)
    expect(st_rec_li[0].auth).toBe('PLAIN:st_user')
  } finally {
    await tlsStop()
    await stStop()
    rmSync(cert_dir, { recursive: true, force: true })
  }
})

test('smtpSendTry fails over sequentially and aggregates errors when all fail', async () => {
  const [port, rec_li, stop] = await mockSmtpStart(TLS_OFF, null, null, 'PLAIN', 'good', 'pass')
  try {
    const [ok_idx] = await smtpSendTry(
      [
        ['127.0.0.1', port, TLS_OFF, 'bad', 'wrong', 'a@example.com', ''],
        ['127.0.0.1', port, TLS_OFF, 'good', 'pass', 'b@example.com', '']
      ],
      ['to@example.com', 'Failover', 'body', '']
    )
    expect(ok_idx).toBe(1)
    expect(rec_li.length).toBe(1)
    expect(rec_li[0].mail_from).toBe('<b@example.com>')

    let caught = null
    try {
      await smtpSendTry(
        [
          ['127.0.0.1', port, TLS_OFF, 'bad1', 'wrong', 'a@example.com', ''],
          ['127.0.0.1', port, TLS_OFF, 'bad2', 'wrong', 'b@example.com', '']
        ],
        ['to@example.com', 'FailAll', 'body', '']
      )
    } catch (err) {
      caught = err
    }
    expect(caught).not.toBeNull()
    expect(caught.error_li.length).toBe(2)
  } finally {
    await stop()
  }
})

test('smtp workerd bundle includes cloudflare:sockets and excludes node sockets', async () => {
  const virtual_id = resolve(import.meta.dirname, '../probe.js')
  await using bundle = await rolldown({
    input: 'virtual:smtp-probe',
    platform: 'browser',
    external: ['cloudflare:sockets', 'node:net', 'node:tls'],
    resolve: {
      conditionNames: ['workerd', 'import', 'default']
    },
    plugins: [
      {
        name: 'probe',
        resolveId: (id) => (id === 'virtual:smtp-probe' ? virtual_id : null),
        load: (id) =>
          id === virtual_id ? 'import smtp from "@anydb.run/smtp"; export default smtp\n' : null
      }
    ]
  })
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
    [file] = output,
    mod_li = Object.keys(file.modules).map((p) => basename(p))
  expect(mod_li).toContain('conn.js')
  expect(mod_li).toContain('tls.js')
  expect(file.code).toContain('cloudflare:sockets')
  expect(file.code).not.toContain('node:net')
  expect(file.code).not.toContain('node:tls')
})
