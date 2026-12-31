import { expect, test } from 'bun:test'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer, request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  STATUS_HAS_CA,
  STATUS_HAS_LEAF,
  STATUS_SAN_LI,
  STATUS_TRUSTED,
  certEnsure,
  certStatus
} from '../index.js'

const tmpMake = () => mkdtempSync(join(tmpdir(), 'anydb-cert-'))

test('certEnsure creates valid CA and SAN leaf certs with 0600 keys and strict TLS handshake', async () => {
  const dir = tmpMake()
  let server
  try {
    const empty_status = await certStatus(dir)
    expect(empty_status[STATUS_HAS_CA]).toBe(false)
    expect(empty_status[STATUS_TRUSTED]).toBe(false)
    expect(empty_status[STATUS_HAS_LEAF]).toBe(false)

    const [ca_crt, ca_key, leaf_crt, leaf_key, ca_created, leaf_created] = await certEnsure(dir)
    expect(ca_created).toBe(true)
    expect(leaf_created).toBe(true)
    expect(statSync(ca_key).mode & 0o777).toBe(0o600)
    expect(statSync(leaf_key).mode & 0o777).toBe(0o600)

    const ca_pem = readFileSync(ca_crt, 'utf8'),
      leaf_pem = readFileSync(leaf_crt, 'utf8'),
      key_pem = readFileSync(leaf_key, 'utf8'),
      ca_x509 = new X509Certificate(ca_pem),
      leaf_x509 = new X509Certificate(leaf_pem),
      ca_span = Date.parse(ca_x509.validTo) - Date.parse(ca_x509.validFrom),
      leaf_span = Date.parse(leaf_x509.validTo) - Date.parse(leaf_x509.validFrom)
    expect(ca_x509.ca).toBe(true)
    expect(leaf_x509.ca).toBe(false)
    expect(ca_span).toBeGreaterThanOrEqual(36499 * 86400000)
    expect(leaf_span).toBeGreaterThan(823 * 86400000)
    expect(leaf_span).toBeLessThanOrEqual(825 * 86400000)
    expect(leaf_x509.verify(ca_x509.publicKey)).toBe(true)
    expect(leaf_x509.checkHost('localhost')).toBe('localhost')
    expect(leaf_x509.checkHost('a.anydb.local')).toBe('*.anydb.local')
    expect(leaf_x509.checkIP('127.0.0.1')).toBe('127.0.0.1')
    expect(leaf_x509.checkIP('::1')).toBe('::1')

    // Real Node HTTPS handshake with strict verification against our local CA.
    server = createServer({ cert: leaf_pem, key: key_pem }, (_req, res) => {
      res.writeHead(200)
      res.end('tls-ok')
    })
    await new Promise((done) => server.listen(0, '127.0.0.1', done))
    const port = server.address().port,
      body = await new Promise((done, fail) => {
        const req = request(
          {
            host: '127.0.0.1',
            port,
            servername: 'sub.anydb.local',
            ca: ca_pem,
            rejectUnauthorized: true
          },
          (res) => {
            let text = ''
            res.on('data', (chunk) => {
              text += chunk
            })
            res.on('end', () => done(text))
          }
        )
        req.on('error', fail)
        req.end()
      })
    expect(body).toBe('tls-ok')

    // Second call is completely idempotent.
    const [, , , , ca_created2, leaf_created2] = await certEnsure(dir)
    expect(ca_created2).toBe(false)
    expect(leaf_created2).toBe(false)

    // Adding a new domain re-signs only the leaf while keeping the trusted Root CA unchanged.
    const [, , , , ca_created3, leaf_created3] = await certEnsure(dir, ['custom.test'])
    expect(ca_created3).toBe(false)
    expect(leaf_created3).toBe(true)
    expect(readFileSync(ca_crt, 'utf8')).toBe(ca_pem)
    const leaf3 = new X509Certificate(readFileSync(leaf_crt, 'utf8'))
    expect(leaf3.checkHost('custom.test')).toBe('custom.test')
    expect(leaf3.verify(ca_x509.publicKey)).toBe(true)

    const status = await certStatus(dir)
    expect(status[STATUS_HAS_CA]).toBe(true)
    expect(status[STATUS_HAS_LEAF]).toBe(true)
    expect(status[STATUS_SAN_LI]).toContain('DNS:custom.test')

    // force=true rotates the CA and leaf.
    const [, , , , ca_created4, leaf_created4] = await certEnsure(dir, undefined, true)
    expect(ca_created4).toBe(true)
    expect(leaf_created4).toBe(true)
    expect(readFileSync(ca_crt, 'utf8')).not.toBe(ca_pem)
  } finally {
    if (server) await new Promise((done) => server.close(done))
    rmSync(dir, { recursive: true, force: true })
  }
})
