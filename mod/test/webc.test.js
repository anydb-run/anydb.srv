import { expect, test } from 'bun:test'
import { createServer } from 'node:http'
import rpcCall from '../webc/rpc.js'
import authApi from '../webc/Auth.api.js'
import userConfApi from '../webc/UserConf.api.js'
import siteApi from '../webc/Site.api.js'
import { bytesToHashB64 } from '../file/src/s3Sign.js'

const bodyRead = async (req) => {
  const chunk_li = []
  for await (const chunk of req) chunk_li.push(chunk)
  return Buffer.concat(chunk_li)
}

test('webc adapters handle 428 captcha replay, direct logo upload/recrop, and site RPCs', async () => {
  const log_li = []
  let need_captcha = true,
    uploaded_bytes = null,
    origin = ''

  const server = createServer(async (req, res) => {
    const path = new URL(req.url, origin).pathname,
      raw = await bodyRead(req)
    if (req.method === 'PUT' && path.startsWith('/s3/')) {
      uploaded_bytes = new Uint8Array(raw)
      log_li.push(['PUT', path])
      res.writeHead(200).end()
      return
    }
    const body = JSON.parse(raw.toString('utf8'))
    log_li.push(['POST', path, body])
    if (path === '/auth/code/send' && need_captcha) {
      need_captcha = false
      res.writeHead(428).end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    if (path === '/file/presign') {
      res.end(JSON.stringify([0, origin + '/s3/' + body[0], body[0]]))
      return
    }
    if (path === '/file/confirm') {
      res.end(JSON.stringify('1'))
      return
    }
    if (path === '/logo/set') {
      res.end(JSON.stringify(body))
      return
    }
    res.end(JSON.stringify(['ok', path, body]))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  origin = 'http://127.0.0.1:' + server.address().port

  try {
    let captcha_calls = 0
    const captchaOpen = async () => {
        ++captcha_calls
        return true
      },
      direct = await rpcCall('/auth/code/send', [1, 'a@b.c', 2], captchaOpen, origin)
    expect(direct[0]).toBe('ok')
    expect(captcha_calls).toBe(1)

    const [[sessionList], methods, sendCode] = authApi(captchaOpen, origin)
    expect((await sessionList())[1]).toBe('/auth/session/list')
    expect((await sendCode(1, 2, 'u@b.c'))[1]).toBe('/auth/code/send')
    const [loginFn] = methods(1)
    expect((await loginFn('u@b.c', 'pwd'))[1]).toBe('/auth/login')

    const [, , logoSave] = userConfApi(captchaOpen, 'https://img.example.com', origin),
      file_bytes = new Uint8Array([1, 2, 3, 4, 5]),
      expected_hash = bytesToHashB64(
        new Uint8Array(await crypto.subtle.digest('SHA-256', file_bytes))
      ),
      file = new File([file_bytes], 'a.png', { type: 'image/png' }),
      [saved1, url1] = await logoSave(null, [file, 10, 20, 256])
    expect(saved1).toEqual([expected_hash, 10, 20, 256])
    expect(url1).toBe('https://img.example.com/img/' + expected_hash + '/10-20-256/128.avif')
    expect(uploaded_bytes).toEqual(file_bytes)

    log_li.length = 0
    const [saved2, url2] = await logoSave(null, [null, 30, 40, 320], expected_hash)
    expect(saved2).toEqual([expected_hash, 30, 40, 320])
    expect(url2).toBe('https://img.example.com/img/' + expected_hash + '/30-40-320/128.avif')
    expect(log_li.some((item) => item[1] === '/file/presign')).toBe(false)
    expect(log_li.some((item) => item[0] === 'PUT')).toBe(false)

    const [siteList, siteCreate, siteUpdate, siteMod, siteHostAdd, siteHostRm, siteRm] = siteApi(
      captchaOpen,
      origin
    )
    expect((await siteList())[1]).toBe('/site/list')
    expect((await siteCreate('A', ['a.local'], ['sslops']))[2]).toEqual([
      'A',
      ['a.local'],
      ['sslops'],
      []
    ])
    expect((await siteUpdate('1', 'B', 0))[2]).toEqual(['1', 'B', 0])
    expect((await siteMod('1', 'auth', true))[2]).toEqual(['1', 'auth', true])
    expect((await siteHostAdd('1', 'a2.local'))[2]).toEqual(['1', 'a2.local'])
    expect((await siteHostRm('1', 'a2.local'))[2]).toEqual(['1', 'a2.local'])
    expect((await siteRm('1'))[2]).toEqual(['1'])
  } finally {
    server.closeAllConnections?.()
    await new Promise((done) => server.close(done))
  }
})
