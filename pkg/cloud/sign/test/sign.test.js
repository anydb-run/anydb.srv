import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import { acs3Body, acs3Headers, acs3Host } from '../src/acs3.js'
import { cfAuthHeaders, cfReq } from '../src/cloudflare.js'
import { hex, pathEncode, rfc3986 } from '../src/encoding.js'
import { hmacHex, sha256Hex } from '../src/hash.js'
import { hwSignHeaders } from '../src/huawei.js'
import pages from '../src/page.js'
import {
  backoffMs,
  RETRY_COUNT,
  RETRY_DELAY_MS,
  RETRY_FACTOR,
  RETRY_JITTER,
  RETRY_MAX,
  RETRY_MAX_DELAY_MS,
  RETRY_OK,
  RETRY_VAL,
  RETRY_WAIT,
  retryRun,
  retryWrap
} from '../src/retry.js'
import { TC3_HEADER_THREE, TC3_HEADER_TWO, tc3Authorization, tc3Headers } from '../src/tc3.js'

test('ACS3 signing matches the reference vector and handles host RPC', async () => {
  expect(
    acs3Body([
      ['b', '2'],
      ['a', '1']
    ])
  ).toBe('a=1&b=2')
  const headers = await acs3Headers(
      'ak',
      'sk',
      'cdn.aliyuncs.com',
      'Test',
      '2020-01-01',
      'a=1',
      new Date(1700000000000),
      'nonce',
      'POST',
      ''
    ),
    map = new Map(headers)
  expect(map.get('x-acs-content-sha256')).toBe(
    'c22fea5d7428e5cf47ef6354c97c9223c95d6dcdc3e0d2300ff79056b1ff3d85'
  )
  expect(map.get('authorization')).toBe(
    'ACS3-HMAC-SHA256 Credential=ak,SignedHeaders=content-type;host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version,Signature=003cff75d8e046cb017883f4412b5c6bac64512814515538704c2c81b9b8bbf8'
  )

  const ok_res = await acs3Host(
    'ak',
    'sk',
    'cdn.aliyuncs.com',
    'DescribeDomains',
    '2018-05-10',
    [['PageNumber', 1]],
    'POST',
    [],
    async (url, init) => {
      expect(url).toBe('https://cdn.aliyuncs.com/')
      expect(init.redirect).toBe('manual')
      return {
        ok: true,
        status: 200,
        json: async () => ({ RequestId: 'r1' })
      }
    }
  )
  expect(ok_res).toEqual({ RequestId: 'r1' })

  await expect(
    acs3Host(
      'ak',
      'sk',
      'cdn.aliyuncs.com',
      'DescribeDomains',
      '2018-05-10',
      [],
      'POST',
      [],
      async () => ({
        ok: false,
        status: 400,
        json: async () => ({ Code: 'InvalidDomain.NotFound' })
      })
    )
  ).rejects.toThrow('Aliyun DescribeDomains failed (400): InvalidDomain.NotFound')
})

test('Huawei DNS signing matches the reference vector and supports JSON POST', async () => {
  const headers = await hwSignHeaders(
      'ak',
      'sk',
      'GET',
      'https://dns.myhuaweicloud.com/v2/zones?name=x',
      '',
      new Date(1700000000000)
    ),
    map = new Map(headers.map(([key, value]) => [key.toLowerCase(), value]))
  expect(map.get('x-sdk-date')).toBe('20231114T221320Z')
  expect(map.get('authorization')).toBe(
    'SDK-HMAC-SHA256 Access=ak, SignedHeaders=host;x-sdk-date, Signature=ad14199ffa34e56f6f0258af5c0c1954a6efd8a966e8cf70b9b35db25ff59cbc'
  )

  const post_headers = await hwSignHeaders(
      'ak',
      'sk',
      'POST',
      'https://dns.myhuaweicloud.com/v2/zones',
      '{"name":"example.com."}',
      new Date(1700000000000)
    ),
    post_map = new Map(post_headers.map(([key, value]) => [key.toLowerCase(), value]))
  expect(post_map.get('content-type')).toBe('application/json')
  expect(post_map.get('authorization')).toContain('SignedHeaders=content-type;host;x-sdk-date')
})

test('Tencent TC3 signing matches reference vectors and validates credentials', async () => {
  const auth = await tc3Authorization(
    'id',
    'key',
    'teo',
    'DescribeZones',
    '{"Filters":[]}',
    1700000000,
    'teo.tencentcloudapi.com',
    'application/json; charset=utf-8',
    TC3_HEADER_TWO
  )
  expect(auth).toBe(
    'TC3-HMAC-SHA256 Credential=id/2023-11-14/teo/tc3_request, SignedHeaders=content-type;host, Signature=a997cbccc52dafdc83b2cc99fbce57bb450f96570052313b301e5d7c7b9c84af'
  )

  const auth3 = await tc3Authorization(
    'id',
    'key',
    'teo',
    'DescribeZones',
    '{"Filters":[]}',
    1700000000,
    'teo.tencentcloudapi.com',
    'application/json; charset=utf-8',
    TC3_HEADER_THREE
  )
  expect(auth3).toBe(
    'TC3-HMAC-SHA256 Credential=id/2023-11-14/teo/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=f5d57a428bd609d69f7848fb6c491a27212be71dc414cf9b4b27054896fce8d0'
  )

  const hdr_li = await tc3Headers(
      'id',
      'key',
      'teo',
      'DescribeZones',
      '{"Filters":[]}',
      1700000000,
      'teo.tencentcloudapi.com',
      '2022-09-01',
      'ap-guangzhou'
    ),
    hdr_map = new Map(hdr_li)
  expect(hdr_map.get('Authorization')).toBe(auth3)
  expect(hdr_map.get('X-TC-Version')).toBe('2022-09-01')
  expect(hdr_map.get('X-TC-Region')).toBe('ap-guangzhou')

  for (const item of [
    ['', 'key', 'teo', 'DescribeZones', '{}', 1700000000, 'teo.tencentcloudapi.com'],
    ['id', '', 'teo', 'DescribeZones', '{}', 1700000000, 'teo.tencentcloudapi.com'],
    ['id', 'key', '', 'DescribeZones', '{}', 1700000000, 'teo.tencentcloudapi.com'],
    ['id', 'key', 'teo', 'DescribeZones', '{}', 1700000000, '']
  ])
    await expect(tc3Authorization(...item)).rejects.toThrow('Missing Tencent Cloud credentials')
})

test('Cloudflare auth headers and cfReq support API Token and Global Key', async () => {
  expect(cfAuthHeaders('cf_tok')).toEqual([['Authorization', 'Bearer cf_tok']])
  expect(cfAuthHeaders(['a@b.com', 'gkey'], true)).toEqual([
    ['X-Auth-Email', 'a@b.com'],
    ['X-Auth-Key', 'gkey'],
    ['Content-Type', 'application/json']
  ])
  expect(() => cfAuthHeaders('')).toThrow('Missing Cloudflare API credentials')
  expect(() => cfAuthHeaders(['a@b.com', ''])).toThrow('Missing Cloudflare Global Key credentials')

  const result = await cfReq('tok', '/zones', 'GET', undefined, async (url, init) => {
    expect(url).toBe('https://api.cloudflare.com/client/v4/zones')
    expect(init.headers).toEqual([['Authorization', 'Bearer tok']])
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, result: [{ id: 'z1' }] })
    }
  })
  expect(result).toEqual([{ id: 'z1' }])

  let err_caught = null
  try {
    await cfReq('bad', '/zones', 'POST', { name: 'x' }, async () => ({
      ok: false,
      status: 403,
      json: async () => ({
        success: false,
        errors: [{ code: 10000, message: 'request is not authorized' }]
      })
    }))
  } catch (err) {
    err_caught = err
  }
  expect(err_caught?.status).toBe(403)
  expect(err_caught?.apiCode).toBe(10000)
  expect(err_caught?.accessDenied).toBe(true)
})

test('RFC3986 encoding, hashes, pagination, and exponential backoff retry work cleanly', async () => {
  expect(rfc3986("a b!'()*~")).toBe('a%20b%21%27%28%29%2A~')
  expect(pathEncode('/a b/c!')).toBe('/a%20b/c%21')
  expect(hex(Uint8Array.of(0, 15, 255))).toBe('000fff')
  expect(await sha256Hex('abc')).toBe(
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  )
  expect(await hmacHex('key', 'The quick brown fox jumps over the lazy dog')).toBe(
    'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8'
  )

  const rows = Array.from({ length: 5 }, (_, i) => [i + 1]),
    read = (page, size) => {
      const start = (page - 1) * size
      return [rows.slice(start, start + size), rows.length]
    },
    forward = [],
    reverse = []
  for await (const page of pages(read, 2)) forward.push(...page)
  for await (const page of pages(read, 2, true)) reverse.push(...page)
  expect(forward).toEqual(rows)
  expect(reverse).toEqual([[5], [3], [4], [1], [2]])

  expect(backoffMs(0, 100, 1000, 2, 0)).toBe(100)
  expect(backoffMs(2, 100, 1000, 2, 0)).toBe(400)
  expect(backoffMs(5, 100, 1000, 2, 0)).toBe(1000)
  expect(backoffMs(1, 100, 1000, 2, 0.5, () => 0)).toBe(100)
  expect(backoffMs(1, 100, 1000, 2, 0.5, () => 1)).toBe(300)

  const wait_li = []
  let calls = 0
  const res = await retryRun(async () => {
    calls += 1
    if (calls < 3) throw Error('transient')
    return 'ok'
  }, [
    [RETRY_MAX, 3],
    [RETRY_DELAY_MS, 10],
    [RETRY_FACTOR, 2],
    [RETRY_MAX_DELAY_MS, 30],
    [RETRY_JITTER, 0],
    [RETRY_WAIT, async (ms) => wait_li.push(ms)]
  ])
  expect(res[RETRY_VAL]).toBe('ok')
  expect(res[RETRY_COUNT]).toBe(2)
  expect(wait_li).toEqual([10, 20])

  const wrapped = retryWrap(
    async (x) => x + 1,
    [
      [RETRY_MAX, 1],
      [RETRY_OK, (v) => v > 1]
    ]
  )
  expect(await wrapped(5)).toEqual([6, 0])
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
        input: 'virtual:cloud-sign-probe',
        platform: 'browser',
        plugins: [
          {
            name: 'probe',
            resolveId: (id) => (id === 'virtual:cloud-sign-probe' ? virtual_id : null),
            load: (id) => (id === virtual_id ? code : null)
          }
        ]
      })
      const { output } = await bundle.generate({ format: 'esm', codeSplitting: false })
      return Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
    },
    cf_mods = await bundleOne(
      'import { cfAuthHeaders } from "@anydb.run/cloud-sign/cloudflare"; export default cfAuthHeaders\n'
    ),
    tc3_mods = await bundleOne(
      'import { tc3Authorization } from "@anydb.run/cloud-sign/tc3"; export default tc3Authorization\n'
    )
  expect(cf_mods.some((p) => p.endsWith('/cloud/sign/src/cloudflare.js'))).toBe(true)
  expect(cf_mods.some((p) => p.endsWith('/cloud/sign/src/acs3.js'))).toBe(false)
  expect(cf_mods.some((p) => p.endsWith('/cloud/sign/src/tc3.js'))).toBe(false)
  expect(tc3_mods.some((p) => p.endsWith('/cloud/sign/src/tc3.js'))).toBe(true)
  expect(tc3_mods.some((p) => p.endsWith('/cloud/sign/src/huawei.js'))).toBe(false)
})
