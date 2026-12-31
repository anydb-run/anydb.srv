import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import serveStart, { SERVE_CERT, SERVE_HOST, SERVE_KEY, SERVE_PORT } from '../index.js'

test('serveStart serves GET, POST, HEAD, 204, errors, and multiple Set-Cookie headers over HTTP', async () => {
  await using srv = await serveStart(
    async (req) => {
      const { pathname } = new URL(req.url)
      if (pathname === '/echo' && req.method === 'POST') {
        const body = await req.text()
        return new Response('echo:' + body, { status: 201 })
      }
      if (pathname === '/empty') return new Response(null, { status: 204 })
      if (pathname === '/boom') throw Error('boom')
      const headers = new Headers({ 'content-type': 'text/plain' })
      headers.append('set-cookie', 'a=1; Path=/')
      headers.append('set-cookie', 'b=2; Path=/')
      return new Response('ok', { headers })
    },
    [
      [SERVE_HOST, '127.0.0.1'],
      [SERVE_PORT, 0]
    ]
  )
  const [url, port] = srv
  expect(url.protocol).toBe('http:')
  expect(port).toBeGreaterThan(0)
  const get_res = await fetch(url.href + 'ping')
  expect(get_res.status).toBe(200)
  expect(await get_res.text()).toBe('ok')
  expect(get_res.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/'])
  const head_res = await fetch(url.href + 'ping', { method: 'HEAD' })
  expect(head_res.status).toBe(200)
  expect(await head_res.text()).toBe('')
  const empty_res = await fetch(url.href + 'empty')
  expect(empty_res.status).toBe(204)
  expect(await empty_res.text()).toBe('')
  const post_res = await fetch(url.href + 'echo', {
    method: 'POST',
    body: 'hello'
  })
  expect(post_res.status).toBe(201)
  expect(await post_res.text()).toBe('echo:hello')
  const err_res = await fetch(url.href + 'boom')
  expect(err_res.status).toBe(500)
})

test('serveStart serves HTTPS when cert and key are supplied', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anydb-serve-tls-')),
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
      '/CN=127.0.0.1'
    ],
    { stdio: 'ignore' }
  )
  try {
    await using srv = await serveStart(
      () => new Response('tls-ok'),
      [
        [SERVE_HOST, '127.0.0.1'],
        [SERVE_PORT, 0],
        [SERVE_CERT, readFileSync(cert_path)],
        [SERVE_KEY, readFileSync(key_path)]
      ]
    )
    const [url] = srv
    expect(url.protocol).toBe('https:')
    const res = await fetch(url.href, { tls: { rejectUnauthorized: false } })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('tls-ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
