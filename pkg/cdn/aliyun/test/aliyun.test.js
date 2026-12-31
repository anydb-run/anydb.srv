import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import { open as casOpenProvider } from '../src/cas.js'
import { open as cdnOpenProvider } from '../src/cdn.js'
import { open as esaOpenProvider } from '../src/esa.js'
import esaClean from '../src/esaClean.js'

const leaf = readFileSync(
    resolve(import.meta.dirname, '../../../x509/test/fixture/leaf.pem'),
    'utf8'
  ),
  response = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  }),
  actionOf = (init) => init.headers.find(([key]) => key.toLowerCase() === 'x-acs-action')?.[1],
  esaCert = (id, status, fp, not_before, not_after) => ({
    Id: id,
    FingerprintSha256: fp.repeat(64),
    Type: 'upload',
    Name: 'ops-example.org',
    Status: status,
    CommonName: 'example.org',
    SAN: '*.example.org',
    NotBefore: not_before,
    NotAfter: not_after
  }),
  esaSiteResponse = (domain) => ({
    Sites: [
      {
        SiteId: 's1',
        SiteName: domain,
        AccessType: 'CNAME',
        Status: 'active'
      }
    ],
    TotalCount: 1
  }),
  casRow = (id, tail) => ({
    CertificateId: id,
    Name: 'ops-example.org-17000000000' + tail,
    CommonName: 'example.org',
    Sans: '*.example.org',
    Upload: true,
    Expired: true
  })

test('Aliyun CDN sync uploads a new certificate and skips matching fingerprints', async () => {
  const requests = []
  let cert_bound = false
  const fetch_impl = async (url, init) => {
      const action = actionOf(init)
      requests.push([action, url, init])
      if (action === 'DescribeUserDomains')
        return response({
          Domains: {
            PageData: [
              { DomainName: 'a.example.org', DomainStatus: 'online' },
              { DomainName: 'b.example.org', DomainStatus: 'offline' }
            ]
          },
          TotalCount: 2
        })
      if (action === 'DescribeCdnHttpsDomainList')
        return response({
          CertInfos: {
            CertInfo: cert_bound
              ? [{ DomainName: 'a.example.org', CertStatus: 'ok', CertName: 'old-cert' }]
              : []
          },
          TotalCount: cert_bound ? 1 : 0
        })
      if (action === 'DescribeCdnCertificateDetail') return response({ Cert: leaf })
      if (action === 'SetCdnDomainSSLCertificate') return response({})
      throw Error('unexpected action ' + action)
    },
    [sync] = cdnOpenProvider('ak', 'sk', fetch_impl)

  expect(
    await sync('example.org', leaf, 'PRIVATE KEY', new Set(['example.org']), 1700000000000)
  ).toEqual([1, 0, 0])
  const set_req = requests.find(([action]) => action === 'SetCdnDomainSSLCertificate')
  expect(set_req[1]).toBe('https://cdn.aliyuncs.com/')
  expect(set_req[2].body).toContain('DomainName=a.example.org')
  expect(set_req[2].body).toContain('CertName=ops-a.example.org-1700000000000')
  expect(set_req[2].body).toContain('SSLPri=PRIVATE%20KEY')

  cert_bound = true
  const [sync2] = cdnOpenProvider('ak', 'sk', fetch_impl)
  expect(await sync2('example.org', leaf, 'KEY', new Set(['example.org']), 1700000000000)).toEqual([
    0, 0, 1
  ])
})

test('Aliyun ESA sync uploads upload-type certificate and cleanup validates two-phase', async () => {
  const requests = [],
    fetch_impl = async (url, init) => {
      const action = actionOf(init)
      requests.push([action, url, init])
      if (action === 'ListSites') return response(esaSiteResponse('example.org'))
      if (action === 'ListCertificates') return response({ Result: [], TotalCount: 0 })
      if (action === 'SetCertificate') return response({})
      throw Error('unexpected action ' + action)
    },
    [sync] = esaOpenProvider('ak', 'sk', fetch_impl)
  expect(await sync('example.org', leaf, 'KEY')).toEqual([1, 0, 0])
  const set_req = requests.find(([action]) => action === 'SetCertificate')
  expect(set_req[1]).toBe('https://esa.cn-hangzhou.aliyuncs.com/')
  expect(set_req[2].body).toContain('SiteId=s1')
  expect(set_req[2].body).toContain('Type=upload')
  expect(set_req[2].body).toContain('Name=ops-example.org')

  const now_ms = Date.UTC(2027, 0, 1),
    rows = [
      esaCert('cur', 'OK', 'b', '2026-01-01T00:00:00Z', '2027-06-01T00:00:00Z'),
      esaCert('old', 'Expired', 'c', '2025-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
    ],
    calls = [],
    call = async (action, params) => {
      calls.push([action, params])
      if (action === 'ListSites') return esaSiteResponse('example.org')
      if (action === 'ListCertificates')
        return { Result: rows, TotalCount: rows.length, PageNumber: 1, PageSize: 20, SiteId: 's1' }
      if (action === 'GetCertificate') {
        const id = params.find(([k]) => k === 'Id')[1]
        return { SiteId: 's1', Result: rows.find((r) => r.Id === id) }
      }
      if (action === 'DeleteCertificate') {
        const id = params.find(([k]) => k === 'Id')[1]
        rows.splice(
          rows.findIndex((r) => r.Id === id),
          1
        )
        return {}
      }
      throw Error('unexpected action ' + action)
    }
  expect(await esaClean(call, now_ms, 'example.org')).toEqual([1, 0])
  expect(calls.some(([action]) => action === 'DeleteCertificate')).toBe(true)

  // Ambiguous ready certificates reject without deleting
  const ambig_calls = [],
    ambig_rows = [
      esaCert('cur-1', 'OK', 'a', '2026-01-01T00:00:00Z', '2027-06-01T00:00:00Z'),
      esaCert('cur-2', 'OK', 'b', '2026-01-01T00:00:00Z', '2027-06-01T00:00:00Z'),
      esaCert('old', 'Expired', 'c', '2025-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
    ]
  await expect(
    esaClean(
      async (action) => {
        ambig_calls.push(action)
        if (action === 'ListSites') return esaSiteResponse('example.org')
        return {
          Result: ambig_rows,
          TotalCount: ambig_rows.length,
          PageNumber: 1,
          PageSize: 20,
          SiteId: 's1'
        }
      },
      now_ms,
      'example.org'
    )
  ).rejects.toThrow('Ambiguous ESA certificate')
  expect(ambig_calls.includes('DeleteCertificate')).toBe(false)
})

test('CAS cleanup ignores bound certs, keeps CertInUse, and propagates fatal errors', async () => {
  const delete_li = [],
    fetch_impl = async (_url, init) => {
      const action = actionOf(init)
      if (action === 'ListUserCertificateOrder')
        return response({
          CertificateOrderList: [
            casRow(100, '00'),
            casRow(200, '01'),
            casRow(300, '02'),
            casRow(400, '03')
          ],
          TotalCount: 4
        })
      if (action === 'ListCloudResources') return response({ Data: [{ CertId: 100 }], Total: 1 })
      if (action === 'DescribeCdnHttpsDomainList')
        return response({
          CertInfos: {
            CertInfo: [
              {
                DomainName: 'example.org',
                CertStatus: 'ok',
                CertName: 'ops-example.org-1700000000001'
              }
            ]
          },
          TotalCount: 1
        })
      if (action === 'DeleteUserCertificate') {
        const cert_id = new URLSearchParams(init.body).get('CertId')
        delete_li.push(cert_id)
        if (cert_id === '400') return response({ Code: 'CertInUse' }, 400)
        return response({})
      }
      throw Error('unexpected action ' + action)
    },
    [, cleanup] = casOpenProvider('ak', 'sk', fetch_impl)
  expect(await cleanup(0, new Set(['example.org']))).toEqual([1, 1])
  expect(delete_li).toEqual(['300', '400'])

  const [, fail_cleanup] = casOpenProvider('ak', 'sk', async (_u, init) => {
    const action = actionOf(init)
    if (action === 'ListUserCertificateOrder')
      return response({ CertificateOrderList: [casRow(300, '02')], TotalCount: 1 })
    if (action === 'ListCloudResources') return response({ Data: [], Total: 0 })
    if (action === 'DescribeCdnHttpsDomainList')
      return response({ CertInfos: { CertInfo: [] }, TotalCount: 0 })
    if (action === 'DeleteUserCertificate') return response({ Code: 'InternalError' }, 500)
    throw Error('unexpected action ' + action)
  })
  await expect(fail_cleanup(0, new Set(['example.org']))).rejects.toThrow(
    'Aliyun DeleteUserCertificate failed (500): InternalError'
  )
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

  const virtual_id = resolve(import.meta.dirname, '../probe.js')
  await using bundle = await rolldown({
    input: 'virtual:cdn-ali-probe',
    platform: 'browser',
    plugins: [
      {
        name: 'probe',
        resolveId: (id) => (id === 'virtual:cdn-ali-probe' ? virtual_id : null),
        load: (id) =>
          id === virtual_id
            ? 'import { open } from "@anydb.run/cdn-aliyun/cdn"; export default open\n'
            : null
      }
    ]
  })
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
    mods = Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
  expect(mods.some((p) => p.endsWith('/cdn/aliyun/src/cdn.js'))).toBe(true)
  expect(mods.some((p) => p.endsWith('/cdn/aliyun/src/esa.js'))).toBe(false)
  expect(mods.some((p) => p.includes('/cdn/tencent/'))).toBe(false)
  expect(mods.some((p) => p.includes('/cdn/cloudflare/'))).toBe(false)
})
