import { expect, test } from 'bun:test'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import cookieGet, { cookieIter } from '../get.js'
import {
  COOKIE_DEF,
  COOKIE_DOMAIN,
  COOKIE_MAX_AGE,
  COOKIE_PARTITIONED,
  COOKIE_PATH,
  COOKIE_SAME_SITE,
  COOKIE_SECURE,
  SAME_SITE_NONE
} from '../opt.js'
import cookieRm, { rm } from '../rm.js'
import cookieSet, { set } from '../set.js'

test('cookieGet and cookieIter lazily read Request, Headers, and raw strings', () => {
  const raw = 'a=1;  dt = abc=def ; z=9; empty=; =noname',
    req = new Request('https://example.com/', { headers: { cookie: raw } }),
    hdr = new Headers({ cookie: raw })
  expect(cookieGet(req, 'a')).toBe('1')
  expect(cookieGet(hdr, 'dt')).toBe('abc=def')
  expect(cookieGet(raw, 'z')).toBe('9')
  expect(cookieGet(raw, 'empty')).toBe('')
  expect(cookieGet(raw, 'missing')).toBe('')
  expect([...cookieIter(raw)]).toEqual([
    ['a', '1'],
    ['dt', 'abc=def'],
    ['z', '9'],
    ['empty', '']
  ])
  const first = cookieIter(raw).next()
  expect(first.value).toEqual(['a', '1'])
})

test('cookieSet and cookieRm serialize attributes cleanly', () => {
  expect(cookieSet('dt', 'abc_123')).toBe(
    'dt=abc_123;HttpOnly;SameSite=Lax;Path=/;Max-Age=31536000'
  )
  expect(cookieSet('cap', 'tok', 120)).toBe('cap=tok;HttpOnly;SameSite=Lax;Path=/;Max-Age=120')
  expect(cookieRm('cap')).toBe('cap=;HttpOnly;SameSite=Lax;Path=/;Max-Age=0')
  expect(set('x', '1', COOKIE_DEF)).toBe('x=1;HttpOnly;SameSite=Lax;Path=/')
  expect(set('k', 'v', [[COOKIE_MAX_AGE, 60]])).toBe('k=v;Max-Age=60')
  expect(set('d', '1', [...COOKIE_DEF, [COOKIE_DOMAIN, 'example.com'], [COOKIE_MAX_AGE, 60]])).toBe(
    'd=1;HttpOnly;SameSite=Lax;Path=/;Domain=example.com;Max-Age=60'
  )
  expect(
    set('u', 'tok', [
      [COOKIE_SAME_SITE, SAME_SITE_NONE],
      [COOKIE_SECURE],
      [COOKIE_PARTITIONED],
      [COOKIE_PATH, '/app'],
      [COOKIE_DOMAIN, 'example.com'],
      [COOKIE_MAX_AGE, 60]
    ])
  ).toBe('u=tok;SameSite=None;Secure;Partitioned;Path=/app;Domain=example.com;Max-Age=60')
  expect(
    rm('u', [
      [COOKIE_PATH, '/app'],
      [COOKIE_DOMAIN, 'example.com']
    ])
  ).toBe('u=;Path=/app;Domain=example.com;Max-Age=0')
})

test('subpath exports tree-shake read and write modules independently', async () => {
  const virtual_id = resolve(import.meta.dirname, '../probe.js'),
    bundleOne = async (code) => {
      await using bundle = await rolldown({
        input: 'virtual:cookie-probe',
        platform: 'browser',
        plugins: [
          {
            name: 'probe',
            resolveId: (id) => (id === 'virtual:cookie-probe' ? virtual_id : null),
            load: (id) => (id === virtual_id ? code : null)
          }
        ]
      })
      const { output } = await bundle.generate({ format: 'esm', codeSplitting: false })
      return [output[0].code, Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))]
    },
    [, get_mods] = await bundleOne(
      'import cookieGet from "@anydb.run/cookie/get"; export default cookieGet\n'
    ),
    [set_code, set_mods] = await bundleOne(
      'import cookieSet from "@anydb.run/cookie/set"; export default cookieSet\n'
    ),
    [, rm_mods] = await bundleOne(
      'import cookieRm from "@anydb.run/cookie/rm"; export default cookieRm\n'
    )
  expect(get_mods.some((p) => p.endsWith('/cookie/get.js'))).toBe(true)
  expect(get_mods.some((p) => p.endsWith('/cookie/set.js'))).toBe(false)
  expect(get_mods.some((p) => p.endsWith('/cookie/opt.js'))).toBe(false)
  expect(set_mods.some((p) => p.endsWith('/cookie/set.js'))).toBe(true)
  expect(set_mods.some((p) => p.endsWith('/cookie/get.js'))).toBe(false)
  expect(set_code.includes('Partitioned')).toBe(false)
  expect(rm_mods.some((p) => p.endsWith('/cookie/rm.js'))).toBe(true)
  expect(rm_mods.some((p) => p.endsWith('/cookie/set.js'))).toBe(false)
})
