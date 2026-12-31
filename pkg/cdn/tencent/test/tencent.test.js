import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import { SSL_HOST, tc3Call, TEO_HOST, TEO_SERVICE, TEO_VER } from '../src/api.js'
import { open as sslOpen, sslDeploy } from '../src/ssl.js'
import { open as teoOpen, teoFreeSync } from '../src/teo.js'

const leaf = readFileSync(
    resolve(import.meta.dirname, '../../../x509/test/fixture/leaf.pem'),
    'utf8'
  ),
  alt = '-----BEGIN CERTIFICATE-----\nAQIDBAUGBwg=\n-----END CERTIFICATE-----\n',
  resJson = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify({ Response: body })
  }),
  headerVal = (headers, name) => headers.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1],
  NOW_MS = Date.parse('2026-06-01T00:00:00Z'),
  FUTURE = '2027-06-01 00:00:00',
  PAST = '2025-06-01 00:00:00'

test('EdgeOne sync skips matching cert and upgrades eofreecert/mismatched hosts', async () => {
  const teo_calls = [],
    ssl_calls = [],
    fetch_impl = async (url, init) => {
      const action = headerVal(init.headers, 'x-tc-action'),
        payload = JSON.parse(init.body)
      if (url === 'https://' + TEO_HOST + '/') {
        teo_calls.push([action, payload])
        if (action === 'DescribeZones')
          return resJson({
            TotalCount: 2,
            Zones: [
              { ZoneId: 'zone-old', ZoneName: 'example.org', Status: 'paused', Paused: true },
              { ZoneId: 'zone-active', ZoneName: 'example.org', Status: 'active', Paused: false }
            ]
          })
        if (action === 'DescribeAccelerationDomains')
          return resJson({
            TotalCount: 3,
            AccelerationDomains: [
              {
                DomainName: 'a.example.org',
                DomainStatus: 'online',
                Certificate: { Mode: 'sslcert', List: [{ CertId: 'cert-cur' }] }
              },
              {
                DomainName: 'b.example.org',
                DomainStatus: 'online',
                Certificate: { Mode: 'eofreecert', List: [{ CertId: 'cert-cur' }] }
              },
              {
                DomainName: 'c.example.org',
                DomainStatus: 'online',
                Certificate: { List: [{ CertId: 'cert-old' }] }
              }
            ]
          })
        return resJson({})
      }
      if (url === 'https://' + SSL_HOST + '/') {
        ssl_calls.push([action, payload])
        if (action === 'DescribeCertificateDetail')
          return resJson({
            CertificateId: payload.CertificateId,
            CertificatePublicKey: payload.CertificateId === 'cert-cur' ? leaf : alt
          })
        if (action === 'DescribeCertificates') return resJson({ TotalCount: 0, Certificates: [] })
        if (action === 'UploadCertificate') return resJson({ CertificateId: 'cert-new' })
      }
      throw Error('Unexpected request: ' + url + ' ' + action)
    },
    [sync] = teoOpen('sid', 'skey', fetch_impl)
  expect(await sync('example.org', leaf, 'KEY')).toEqual([2, 0, 1])
  expect(teo_calls[2]).toEqual([
    'ModifyHostsCertificate',
    {
      ZoneId: 'zone-active',
      Hosts: ['b.example.org', 'c.example.org'],
      Mode: 'sslcert',
      ServerCertInfo: [{ CertId: 'cert-new' }]
    }
  ])
  expect(ssl_calls.map(([a]) => a)).toContain('UploadCertificate')
})

test('EdgeOne free cert sync, cleanup, sslDeploy, and fail-closed SSL cleanup work cleanly', async () => {
  const free_calls = [],
    call = (action, payload) =>
      tc3Call('sid', 'skey', TEO_HOST, TEO_SERVICE, TEO_VER, action, payload, async (_u, init) => {
        free_calls.push([headerVal(init.headers, 'x-tc-action'), JSON.parse(init.body)])
        return resJson({})
      })
  expect(await teoFreeSync(call, 'zone-1', ['A.Example.org.', 'a.example.org'])).toBe(1)
  expect(free_calls).toEqual([
    ['ModifyHostsCertificate', { ZoneId: 'zone-1', Hosts: ['a.example.org'], Mode: 'eofreecert' }]
  ])

  const deleted = [],
    [, cleanup] = teoOpen('sid', 'skey', async (url, init) => {
      const action = headerVal(init.headers, 'x-tc-action'),
        payload = JSON.parse(init.body)
      if (url === 'https://' + TEO_HOST + '/') {
        if (action === 'DescribeZones')
          return resJson({
            TotalCount: 1,
            Zones: [{ ZoneId: 'zone-1', ZoneName: 'example.org', Status: 'active' }]
          })
        if (action === 'DescribeAccelerationDomains')
          return resJson({
            TotalCount: 1,
            AccelerationDomains: [
              {
                DomainName: 'a.example.org',
                DomainStatus: 'online',
                Certificate: { List: [{ CertId: 'cert-bound-exp' }] }
              }
            ]
          })
      }
      if (url === 'https://' + SSL_HOST + '/') {
        if (action === 'DescribeCertificates')
          return resJson({
            TotalCount: 4,
            Certificates: [
              {
                CertificateId: 'cert-active',
                Domain: 'example.org',
                Alias: 'ops-example.org',
                Status: 1,
                CertEndTime: FUTURE
              },
              {
                CertificateId: 'cert-bound-exp',
                Domain: 'example.org',
                Alias: 'ops-example.org',
                Status: 3,
                CertEndTime: PAST
              },
              {
                CertificateId: 'cert-del',
                Domain: 'example.org',
                Alias: 'ops-example.org',
                Status: 3,
                CertEndTime: PAST
              },
              {
                CertificateId: 'cert-foreign',
                Domain: 'example.org',
                Alias: 'manual-keep',
                Status: 3,
                CertEndTime: PAST
              }
            ]
          })
        if (action === 'DescribeCertificateDetail')
          return resJson({
            CertificateId: payload.CertificateId,
            Status: 3,
            CertEndTime: PAST,
            DeployedResources: []
          })
        if (action === 'DeleteCertificate') {
          deleted.push(payload.CertificateId)
          return resJson({ DeleteResult: true })
        }
      }
      throw Error('Unexpected ' + url + ' ' + action)
    })
  expect(await cleanup(NOW_MS, new Set(['example.org']))).toEqual([1, 1])
  expect(deleted).toEqual(['cert-del'])

  const id = await sslDeploy(
    async (action, payload) => {
      expect(action).toBe('DeployCertificateInstance')
      expect(payload.ResourceType).toBe('cdn')
      return { DeployRecordId: 9001 }
    },
    'cdn',
    ['cdn.example.org'],
    'cert-1'
  )
  expect(id).toBe('9001')

  const [, fail_cleanup] = sslOpen('sid', 'skey', async (_u, init) => {
    if (headerVal(init.headers, 'x-tc-action') === 'DescribeCertificates')
      return resJson({ Error: { Code: 'AuthFailure.SignatureFailure' } })
    return resJson({})
  })
  await expect(fail_cleanup(NOW_MS, new Set(['example.org']))).rejects.toThrow()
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
    input: 'virtual:cdn-tc-probe',
    platform: 'browser',
    plugins: [
      {
        name: 'probe',
        resolveId: (id) => (id === 'virtual:cdn-tc-probe' ? virtual_id : null),
        load: (id) =>
          id === virtual_id
            ? 'import { open } from "@anydb.run/cdn-tencent/teo"; export default open\n'
            : null
      }
    ]
  })
  const { output } = await bundle.generate({ format: 'esm', codeSplitting: false }),
    mods = Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
  expect(mods.some((p) => p.endsWith('/cdn/tencent/src/teo.js'))).toBe(true)
  expect(mods.some((p) => p.includes('/cdn/aliyun/'))).toBe(false)
  expect(mods.some((p) => p.includes('/cdn/cloudflare/'))).toBe(false)
})
