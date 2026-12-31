import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import { derChildLi, derRead } from '@anydb.run/x509/der'
import {
  b64uDecode,
  derToPem,
  pemToDer,
  sha256B64u,
  textDecode,
  utf8
} from '@anydb.run/x509/encoding'
import {
  acmeAccountCreate,
  acmeCertDownload,
  acmeChallengeTrigger,
  acmeDir,
  acmeDirAll,
  acmeOrderCreate,
  acmeOrderFinalize,
  acmeOrderGet,
  assertHttpsUrl,
  DIR_ACCOUNT,
  DIR_NONCE,
  DIR_ORDER,
  DIR_REVOKE
} from '../src/client.js'
import { csrCreate } from '../src/csr.js'
import {
  ACCT_KEY,
  ACCT_PEM,
  ACCT_THUMB,
  accountKeyGenerate,
  accountKeyImport,
  dns01Val,
  jwsSign
} from '../src/jws.js'

const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256'
    },
    true,
    ['sign', 'verify']
  ),
  acct_pem = derToPem(
    new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey)),
    'PRIVATE KEY'
  ),
  [acct_key, acct_thumb] = await accountKeyImport(acct_pem),
  { e, kty, n: modulus } = await crypto.subtle.exportKey('jwk', pair.publicKey),
  expected_thumb = await sha256B64u(JSON.stringify({ e, kty, n: modulus })),
  ctx = [acct_key, acct_thumb, 'https://ca/acct/1', 'https://ca/new-nonce', 'https://ca/new-order'],
  headerMap = (entries) => ({
    get: (name) => entries[name.toLowerCase()] ?? null
  }),
  reply = (body, options = {}) => {
    const { status = 200, nonce = 'nonce-next', location = '' } = options
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: headerMap({ 'replay-nonce': nonce, location }),
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body ?? {}))
    }
  },
  jwsBody = (body) => {
    const parsed = JSON.parse(body)
    return {
      protected: JSON.parse(textDecode(b64uDecode(parsed.protected))),
      payload: parsed.payload ? JSON.parse(textDecode(b64uDecode(parsed.payload))) : null,
      raw_payload: parsed.payload,
      signature: parsed.signature
    }
  }

test('acmeDir and acmeDirAll read directory endpoints and reject invalid responses', async () => {
  const directory = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      newNonce: 'https://ca/new-nonce',
      newOrder: 'https://ca/new-order',
      newAccount: 'https://ca/new-acct',
      revokeCert: 'https://ca/revoke'
    })
  })
  expect(await acmeDir('https://ca/directory', directory)).toEqual([
    'https://ca/new-nonce',
    'https://ca/new-order'
  ])
  const all = await acmeDirAll('https://ca/directory', directory)
  expect(all[DIR_NONCE]).toBe('https://ca/new-nonce')
  expect(all[DIR_ORDER]).toBe('https://ca/new-order')
  expect(all[DIR_ACCOUNT]).toBe('https://ca/new-acct')
  expect(all[DIR_REVOKE]).toBe('https://ca/revoke')

  await expect(
    acmeDir('https://ca/directory', async () => ({ ok: false, status: 503 }))
  ).rejects.toThrow('ACME directory failed: 503')
  await expect(
    acmeDir('https://ca/directory', async () => ({
      ok: true,
      status: 200,
      json: async () => ({ newNonce: '', newOrder: 'https://ca/new-order' })
    }))
  ).rejects.toThrow('ACME directory missing endpoint')
})

test('ES256 accountKeyGenerate/accountKeyImport, JWS jwk/kid, and acmeAccountCreate work end-to-end', async () => {
  const generated = await accountKeyGenerate(),
    ec_key = generated[ACCT_KEY],
    ec_thumb = generated[ACCT_THUMB],
    ec_pem = generated[ACCT_PEM],
    [imported_key, imported_thumb] = await accountKeyImport(ec_pem)
  expect(ec_pem.startsWith('-----BEGIN PRIVATE KEY-----')).toBe(true)
  expect(ec_thumb).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(imported_thumb).toBe(ec_thumb)

  const jwk_signed = JSON.parse(
      await jwsSign(imported_key, '', 'https://ca/new-acct', 'nonce-0', {
        termsOfServiceAgreed: true
      })
    ),
    prot = JSON.parse(textDecode(b64uDecode(jwk_signed.protected)))
  expect(prot.alg).toBe('ES256')
  expect(prot.kid).toBeUndefined()
  expect(prot.jwk.kty).toBe('EC')
  expect(prot.jwk.crv).toBe('P-256')
  expect(prot.jwk.d).toBeUndefined()

  const pub_jwk_key = await crypto.subtle.importKey(
    'jwk',
    prot.jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  )
  expect(
    await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pub_jwk_key,
      b64uDecode(jwk_signed.signature),
      utf8(jwk_signed.protected + '.' + jwk_signed.payload)
    )
  ).toBe(true)

  const reg_posts = [],
    reg_fetch = async (url, init) => {
      if (init.method === 'HEAD') return reply(null, { nonce: 'nonce-reg' })
      reg_posts.push([url, jwsBody(init.body)])
      return reply({ status: 'valid' }, { nonce: 'nonce-after', location: 'https://ca/acct/99' })
    }
  expect(
    await acmeAccountCreate(
      ec_key,
      'https://ca/new-acct',
      'https://ca/new-nonce',
      ['mailto:ops@example.org'],
      true,
      reg_fetch
    )
  ).toEqual(['https://ca/acct/99', 'valid', 'nonce-after'])
  expect(reg_posts[0][1].protected.jwk.kty).toBe('EC')
  expect(reg_posts[0][1].payload).toEqual({
    termsOfServiceAgreed: true,
    contact: ['mailto:ops@example.org']
  })
})

test('RSA account key import derives RFC 7638 thumbprint and JWS signs payloads', async () => {
  expect(acct_thumb).toBe(expected_thumb)
  expect(acct_thumb).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(await dns01Val('token-1', acct_thumb)).toBe(await sha256B64u('token-1.' + acct_thumb))
  const body = await jwsSign(acct_key, 'https://ca/acct/1', 'https://ca/order/1', 'nonce-1', {
      identifiers: []
    }),
    parsed = JSON.parse(body),
    verified = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      pair.publicKey,
      b64uDecode(parsed.signature),
      utf8(parsed.protected + '.' + parsed.payload)
    ),
    header = JSON.parse(textDecode(b64uDecode(parsed.protected))),
    payload = JSON.parse(textDecode(b64uDecode(parsed.payload)))
  expect(verified).toBe(true)
  expect(header).toEqual({
    alg: 'RS256',
    kid: 'https://ca/acct/1',
    nonce: 'nonce-1',
    url: 'https://ca/order/1'
  })
  expect(payload).toEqual({ identifiers: [] })
  const empty = JSON.parse(
    await jwsSign(acct_key, 'https://ca/acct/1', 'https://ca/order/1', 'nonce-2', null)
  )
  expect(empty.payload).toBe('')
})

test('acmeOrderCreate posts the order and resolves dns-01 challenges', async () => {
  const posts = []
  let head_calls = 0
  const fetch_impl = async (url, init) => {
      if (init.method === 'HEAD') {
        head_calls += 1
        expect(url).toBe('https://ca/new-nonce')
        return reply(null, { nonce: 'nonce-1' })
      }
      posts.push([url, init.headers.accept, jwsBody(init.body)])
      if (url === 'https://ca/new-order')
        return reply(
          {
            status: 'pending',
            authorizations: ['https://ca/authz/1', 'https://ca/authz/2'],
            finalize: 'https://ca/finalize/1'
          },
          { nonce: 'nonce-2', location: 'https://ca/order/1' }
        )
      if (url === 'https://ca/authz/1') return reply({ status: 'valid' }, { nonce: 'nonce-3' })
      if (url === 'https://ca/authz/2')
        return reply(
          {
            status: 'pending',
            challenges: [
              { type: 'http-01', url: 'https://ca/chal/http', token: 't0' },
              { type: 'dns-01', url: 'https://ca/chal/2', token: 'token-2' }
            ]
          },
          { nonce: 'nonce-4' }
        )
      throw Error('unexpected ACME POST ' + url)
    },
    [order_url, finalize, challenges] = await acmeOrderCreate(
      ctx,
      ['example.org', '*.example.org'],
      fetch_impl
    )
  expect(order_url).toBe('https://ca/order/1')
  expect(finalize).toBe('https://ca/finalize/1')
  expect(challenges).toEqual([['https://ca/chal/2', await dns01Val('token-2', acct_thumb)]])
  expect(head_calls).toBe(1)
  expect(posts[0][0]).toBe('https://ca/new-order')
  expect(posts[0][1]).toBe('application/json')
  expect(posts[0][2].protected.nonce).toBe('nonce-1')
  expect(posts[0][2].payload).toEqual({
    identifiers: [
      { type: 'dns', value: 'example.org' },
      { type: 'dns', value: '*.example.org' }
    ]
  })
  expect(posts[1][0]).toBe('https://ca/authz/1')
  expect(posts[1][2].raw_payload).toBe('')
  expect(posts[1][2].protected.nonce).toBe('nonce-2')
  expect(posts[2][2].protected.nonce).toBe('nonce-3')
})

test('acmeOrderCreate rejects incomplete orders and missing dns-01 challenges', async () => {
  const incomplete = async (url, init) => {
    if (init.method === 'HEAD') return reply(null, { nonce: 'nonce-1' })
    if (url === 'https://ca/new-order')
      return reply({ authorizations: [] }, { nonce: 'nonce-2', location: 'https://ca/order/1' })
    throw Error('unexpected ACME POST ' + url)
  }
  await expect(acmeOrderCreate(ctx, ['example.org'], incomplete)).rejects.toThrow(
    'Incomplete ACME order'
  )
  const no_dns = async (url, init) => {
    if (init.method === 'HEAD') return reply(null, { nonce: 'nonce-1' })
    if (url === 'https://ca/new-order')
      return reply(
        {
          authorizations: ['https://ca/authz/1'],
          finalize: 'https://ca/finalize/1'
        },
        { nonce: 'nonce-2', location: 'https://ca/order/1' }
      )
    if (url === 'https://ca/authz/1')
      return reply(
        {
          status: 'pending',
          challenges: [{ type: 'http-01', url: 'https://ca/chal/http' }]
        },
        { nonce: 'nonce-3' }
      )
    throw Error('unexpected ACME POST ' + url)
  }
  await expect(acmeOrderCreate(ctx, ['example.org'], no_dns)).rejects.toThrow(
    'ACME authz missing dns-01 challenge'
  )

  const invalid_authz = async (url, init) => {
    if (init.method === 'HEAD') return reply(null, { nonce: 'nonce-1' })
    if (url === 'https://ca/new-order')
      return reply(
        {
          authorizations: ['https://ca/authz/bad'],
          finalize: 'https://ca/finalize/1'
        },
        { nonce: 'nonce-2', location: 'https://ca/order/1' }
      )
    if (url === 'https://ca/authz/bad')
      return reply(
        {
          status: 'invalid',
          challenges: [{ type: 'dns-01', url: 'https://ca/chal/bad', token: 'tok' }]
        },
        { nonce: 'nonce-3' }
      )
    throw Error('unexpected ACME POST ' + url)
  }
  await expect(acmeOrderCreate(ctx, ['example.org'], invalid_authz)).rejects.toThrow(
    'ACME authz in unexpected status: invalid'
  )

  expect(() => assertHttpsUrl('http://ca/dir', 'ACME directory URL')).toThrow('must use https://')
  await expect(acmeDir('http://ca/directory')).rejects.toThrow('must use https://')
  await expect(
    acmeDir('https://ca/directory', async () => ({
      ok: true,
      status: 200,
      json: async () => ({ newNonce: 'http://ca/nonce', newOrder: 'https://ca/order' })
    }))
  ).rejects.toThrow('must use https://')
})

test('acmeChallengeTrigger, order status, finalize, cert download, and badNonce retry', async () => {
  const posts = [],
    fetch_impl = async (url, init) => {
      if (init.method === 'HEAD') return reply(null, { nonce: 'nonce-1' })
      posts.push([url, init.headers, jwsBody(init.body)])
      if (url === 'https://ca/chal/1') return reply({}, { nonce: 'nonce-2' })
      if (url === 'https://ca/chal/2') return reply({}, { nonce: 'nonce-3' })
      if (url === 'https://ca/order/1')
        return reply(
          {
            status: 'ready',
            finalize: 'https://ca/finalize/1',
            certificate: 'https://ca/cert/1'
          },
          { nonce: 'nonce-4' }
        )
      if (url === 'https://ca/finalize/1')
        return reply({ status: 'valid', certificate: 'https://ca/cert/1' }, { nonce: 'nonce-5' })
      if (url === 'https://ca/cert/1') return reply('PEM-CHAIN', { nonce: 'nonce-6' })
      throw Error('unexpected ACME POST ' + url)
    }
  await acmeChallengeTrigger(ctx, ['https://ca/chal/1', 'https://ca/chal/2'], fetch_impl)
  expect(posts[0][2].protected.nonce).toBe('nonce-1')
  expect(posts[1][2].protected.nonce).toBe('nonce-2')
  expect(await acmeOrderGet(ctx, 'https://ca/order/1', fetch_impl)).toEqual([
    'ready',
    'https://ca/finalize/1',
    'https://ca/cert/1'
  ])
  expect(await acmeOrderFinalize(ctx, 'https://ca/finalize/1', 'CSR-B64U', fetch_impl)).toEqual([
    'valid',
    'https://ca/cert/1'
  ])
  expect(await acmeCertDownload(ctx, 'https://ca/cert/1', fetch_impl)).toBe('PEM-CHAIN')

  const retry_posts = []
  let heads = 0
  const bad_nonce_impl = async (url, init) => {
    if (init.method === 'HEAD') {
      heads += 1
      return reply(null, { nonce: 'nonce-head-' + heads })
    }
    retry_posts.push(jwsBody(init.body))
    if (retry_posts.length === 1)
      return reply(
        { type: 'urn:ietf:params:acme:error:badNonce' },
        { status: 400, nonce: 'nonce-retry' }
      )
    return reply({ status: 'ready' }, { nonce: 'nonce-done' })
  }
  expect(await acmeOrderGet(ctx, 'https://ca/order/1', bad_nonce_impl)).toEqual(['ready', '', ''])
  expect(retry_posts[0].protected.nonce).toBe('nonce-head-1')
  expect(retry_posts[1].protected.nonce).toBe('nonce-retry')

  await expect(
    acmeOrderGet(ctx, 'https://ca/order/1', async (url, init) =>
      init.method === 'HEAD'
        ? reply(null, { nonce: 'nonce-1' })
        : reply({ type: 'urn:ietf:params:acme:error:unauthorized' }, { status: 403 })
    )
  ).rejects.toThrow('ACME POST failed (403)')
})

test('csrCreate builds a P-256 key and SAN CSR', async () => {
  const [pem, csr_b64u] = await csrCreate('example.org')
  expect(pem.startsWith('-----BEGIN PRIVATE KEY-----')).toBe(true)
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(pem),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  )
  expect(key.type).toBe('private')
  const csr_der = b64uDecode(csr_b64u),
    root = derRead(csr_der, 0),
    fields = derChildLi(csr_der, root[1], root[2]),
    text = textDecode(csr_der)
  expect(root[0]).toBe(0x30)
  expect(fields.length).toBe(3)
  expect(text.includes('example.org')).toBe(true)
  expect(text.includes('*.example.org')).toBe(true)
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

  const virtual_id = resolve(import.meta.dirname, '../probe.js'),
    bundleOne = async (code) => {
      await using bundle = await rolldown({
        input: 'virtual:acme-probe',
        platform: 'browser',
        plugins: [
          {
            name: 'probe',
            resolveId: (id) => (id === 'virtual:acme-probe' ? virtual_id : null),
            load: (id) => (id === virtual_id ? code : null)
          }
        ]
      })
      const { output } = await bundle.generate({ format: 'esm', codeSplitting: false })
      return Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
    },
    jws_mods = await bundleOne(
      'import { dns01Val } from "@anydb.run/acme/jws"; export default dns01Val\n'
    ),
    csr_mods = await bundleOne(
      'import { csrCreate } from "@anydb.run/acme/csr"; export default csrCreate\n'
    )
  expect(jws_mods.some((p) => p.endsWith('/acme/src/jws.js'))).toBe(true)
  expect(jws_mods.some((p) => p.endsWith('/acme/src/client.js'))).toBe(false)
  expect(csr_mods.some((p) => p.endsWith('/acme/src/csr.js'))).toBe(true)
  expect(csr_mods.some((p) => p.endsWith('/acme/src/client.js'))).toBe(false)
})
