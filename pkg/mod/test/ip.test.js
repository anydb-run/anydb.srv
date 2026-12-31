import { expect, test } from 'bun:test'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import cfIpRead from '../device/src/ip/cf.js'
import proxyIpRead from '../device/src/ip/proxy.js'
import { ipValid } from '../device/src/ip/valid.js'

const spyReq = (map) => {
  const seen = []
  return [
    {
      headers: {
        get: (key) => {
          seen.push(key)
          return map[key] ?? null
        }
      }
    },
    seen
  ]
}

test('ipValid enforces strict IPv4 and IPv6 syntax', () => {
  for (const ok of [
    '127.0.0.1',
    '203.0.113.10',
    '0.0.0.0',
    '::1',
    '2001:db8::1',
    '::ffff:192.0.2.1'
  ])
    expect(ipValid(ok)).toBe(true)
  for (const bad of [
    '',
    '999.999.999.999',
    '01.2.3.4',
    '1.2.3',
    ':::',
    '1:2:3:4:5:6:7:8:9',
    '2001::db8::1',
    '127.0.0.1;drop'
  ])
    expect(ipValid(bad)).toBe(false)
})

test('proxyIpRead and cfIpRead are lazy and isolate trusted headers by platform', () => {
  const [r1, s1] = spyReq({
    'x-real-ip': '203.0.113.10',
    'x-forwarded-for': '198.51.100.1',
    'cf-connecting-ip': '1.2.3.4'
  })
  expect(proxyIpRead(r1)).toBe('203.0.113.10')
  expect(s1).toEqual(['x-real-ip'])

  const [r2, s2] = spyReq({
    'x-real-ip': '999.999.999.999',
    'x-forwarded-for': ' 198.51.100.2 , 10.0.0.1 ',
    'cf-connecting-ip': '1.2.3.4'
  })
  expect(proxyIpRead(r2)).toBe('198.51.100.2')
  expect(s2).toEqual(['x-real-ip', 'x-forwarded-for'])

  // Non-CF proxy runtime must ignore spoofed cf-connecting-ip.
  const [r3, s3] = spyReq({ 'cf-connecting-ip': '1.2.3.4' })
  expect(proxyIpRead(r3)).toBeNull()
  expect(s3).toEqual(['x-real-ip', 'x-forwarded-for'])

  // Cloudflare runtime trusts only cf-connecting-ip.
  const [r4, s4] = spyReq({
    'x-real-ip': '9.9.9.9',
    'x-forwarded-for': '8.8.8.8',
    'cf-connecting-ip': '2001:db8::1'
  })
  expect(cfIpRead(r4)).toBe('2001:db8::1')
  expect(s4).toEqual(['cf-connecting-ip'])
})

test('device/ip conditional exports tree-shake opposite platform headers', async () => {
  const virtual_id = resolve(import.meta.dirname, '../ip-probe.js'),
    bundleOne = async (conditions) => {
      await using bundle = await rolldown({
        input: 'virtual:ip-probe',
        platform: 'browser',
        resolve: {
          conditionNames: [...conditions, 'import', 'default']
        },
        plugins: [
          {
            name: 'probe',
            resolveId: (id) => (id === 'virtual:ip-probe' ? virtual_id : null),
            load: (id) =>
              id === virtual_id
                ? 'import ipRead from "@anydb.run/mod/device/ip"; export default ipRead\n'
                : null
          }
        ]
      })
      const { output } = await bundle.generate({ format: 'esm', codeSplitting: false })
      return output[0].code
    },
    cf_code = await bundleOne(['workerd'])
  expect(cf_code).toContain('cf-connecting-ip')
  expect(cf_code).not.toContain('x-real-ip')
  // A generic worker must not trust Cloudflare-specific headers.
  for (const condition_li of [['anydb', 'workerd'], [], ['worker']]) {
    const code = await bundleOne(condition_li)
    expect(code).toContain('x-real-ip')
    expect(code).not.toContain('cf-connecting-ip')
  }
})
