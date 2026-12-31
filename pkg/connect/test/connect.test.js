import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { TLSSocket, createServer as createTlsServer } from 'node:tls'
import { rolldown } from 'rolldown'
import { SOCK_CLOSE, SOCK_READ, SOCK_START_TLS, SOCK_WRITE } from '@anydb.run/connect'
import { ERR_TIMEOUT } from '@anydb.run/connect/err'
import startTls from '@anydb.run/connect/starttls'
import tcp from '@anydb.run/connect/tcp'
import tls from '@anydb.run/connect/tls'

const ENC = new TextEncoder(),
  DEC = new TextDecoder(),
  certGen = () => {
    const dir = mkdtempSync(join(tmpdir(), 'anydb-connect-cert-')),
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
  }

test('default tcp round-trips bytes with 4-element tuple', async () => {
  const srv = createNetServer((sock) => {
    sock.on('data', (chunk) => sock.write(chunk))
  })
  await new Promise((done) => srv.listen(0, '127.0.0.1', done))
  const sock = await tcp('127.0.0.1', srv.address().port, 2000)
  try {
    expect(sock.length).toBe(4)
    await sock[SOCK_WRITE](ENC.encode('ping'))
    expect(DEC.decode(await sock[SOCK_READ]())).toBe('ping')
  } finally {
    await sock[SOCK_CLOSE]()
    await new Promise((done) => srv.close(done))
  }
})

test('default tls and starttls run over TCP base connection', async () => {
  const [cert_dir, key, cert] = certGen(),
    tls_srv = createTlsServer({ key, cert }, (sock) => {
      sock.on('data', (chunk) => sock.write(chunk))
    }),
    starttls_srv = createNetServer((raw) => {
      raw.write('READY\r\n')
      let upgraded = false
      raw.on('data', (chunk) => {
        if (upgraded) return
        if (chunk.toString('utf8').trim() === 'UPGRADE') {
          upgraded = true
          raw.write('GO\r\n')
          const secure = new TLSSocket(raw, { isServer: true, key, cert })
          secure.on('data', (data) => secure.write(data))
        }
      })
    })
  await new Promise((done) => tls_srv.listen(0, '127.0.0.1', done))
  await new Promise((done) => starttls_srv.listen(0, '127.0.0.1', done))
  try {
    await using s1 = await tls('127.0.0.1', tls_srv.address().port, 2000, [
      '127.0.0.1',
      cert,
      false
    ])
    expect(s1.length).toBe(4)
    await s1[SOCK_WRITE](ENC.encode('tls-ok'))
    expect(DEC.decode(await s1[SOCK_READ]())).toBe('tls-ok')

    await using s2 = await startTls('127.0.0.1', starttls_srv.address().port, 2000, [
      '127.0.0.1',
      undefined,
      true
    ])
    expect(s2.length).toBe(5)
    expect(DEC.decode(await s2[SOCK_READ]())).toBe('READY\r\n')
    await s2[SOCK_WRITE](ENC.encode('UPGRADE\r\n'))
    expect(DEC.decode(await s2[SOCK_READ]())).toBe('GO\r\n')
    await s2[SOCK_START_TLS]()
    await s2[SOCK_WRITE](ENC.encode('secret'))
    expect(DEC.decode(await s2[SOCK_READ]())).toBe('secret')
  } finally {
    await new Promise((done) => tls_srv.close(done))
    await new Promise((done) => starttls_srv.close(done))
    rmSync(cert_dir, { recursive: true, force: true })
  }
})

test('connect timeout rejects with ERR_TIMEOUT', async () => {
  // Local TCP server that accepts connections and never sends TLS ServerHello.
  const conn_li = [],
    hang_srv = createNetServer((sock) => {
      conn_li.push(sock)
    })
  await new Promise((done) => hang_srv.listen(0, '127.0.0.1', done))
  let caught = null
  try {
    await tls('127.0.0.1', hang_srv.address().port, 60)
  } catch (err) {
    caught = err
  } finally {
    for (let i = 0; i < conn_li.length; ++i) conn_li[i].destroy()
    await new Promise((done) => hang_srv.close(done))
  }
  expect(caught).not.toBeNull()
  expect(caught.code).toBe(ERR_TIMEOUT)
})

test('subpath conditional exports tree-shake unused transports and opposite platform', async () => {
  const virtual_id = resolve(import.meta.dirname, '../probe.js'),
    bundleOne = async (conditions, spec) => {
      await using bundle = await rolldown({
        input: 'virtual:connect-probe',
        platform: conditions.includes('node') ? 'node' : 'browser',
        external: ['cloudflare:sockets', 'node:net', 'node:tls'],
        resolve: {
          conditionNames: [...conditions, 'import', 'default']
        },
        plugins: [
          {
            name: 'probe',
            resolveId: (id) => (id === 'virtual:connect-probe' ? virtual_id : null),
            load: (id) =>
              id === virtual_id
                ? 'import open from ' + JSON.stringify(spec) + '; export default open\n'
                : null
          }
        ]
      })
      const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
        [file] = output
      return [file.code, Object.keys(file.modules).map((p) => p.replaceAll('\\', '/'))]
    },
    [cf_code, cf_mod_li] = await bundleOne(['workerd'], '@anydb.run/connect/tls'),
    [node_code, node_mod_li] = await bundleOne(['node'], '@anydb.run/connect/tcp')
  expect(cf_mod_li.some((p) => p.endsWith('/cf/tls.js'))).toBe(true)
  expect(cf_mod_li.some((p) => p.endsWith('/cf/tcp.js'))).toBe(true)
  expect(cf_mod_li.some((p) => p.endsWith('/cf/conn.js'))).toBe(true)
  expect(cf_mod_li.some((p) => p.endsWith('/cf/starttls.js'))).toBe(false)
  expect(cf_mod_li.some((p) => p.includes('/node/'))).toBe(false)
  expect(cf_code).toContain('cloudflare:sockets')
  expect(cf_code).not.toContain('startTls')
  expect(cf_code).not.toContain('node:net')
  expect(node_mod_li.some((p) => p.endsWith('/node/tcp.js'))).toBe(true)
  expect(node_mod_li.some((p) => p.endsWith('/node/conn.js'))).toBe(true)
  expect(node_mod_li.some((p) => p.includes('/cf/'))).toBe(false)
  expect(node_code).toContain('node:net')
  expect(node_code).not.toContain('cloudflare:sockets')
})
