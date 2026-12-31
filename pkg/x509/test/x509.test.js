import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { rolldown } from 'rolldown'
import {
  DER_END,
  DER_START,
  DER_TAG,
  derBitStr,
  derChildLi,
  derInt,
  derOctet,
  derOid,
  derOidStr,
  derRead,
  derSeq,
  derSet,
  derTag,
  derUtf8
} from '../src/der.js'
import { domainClean, domainMatch, domainSanMatch, txtFormat } from '../src/domain.js'
import { b64uDecode, b64uEncode, derToPem, hex, pemLi, sha256B64u, utf8 } from '../src/encoding.js'
import { certNeedsRenew, expires, MIN_PER_DAY, nowMin, renewAt } from '../src/time.js'
import {
  CERT_END_MS,
  CERT_START_MS,
  certChainVerify,
  certFingerprint,
  certSanLi,
  certValidity,
  CHAIN_ERR_CA_BASIC,
  CHAIN_ERR_DOMAIN,
  CHAIN_ERR_EMPTY,
  CHAIN_ERR_EXPIRED,
  CHAIN_ERR_LINK,
  CHAIN_ERR_NOT_YET_VALID,
  CHAIN_ERR_SIG,
  CHAIN_OK
} from '../src/x509.js'

const OID_CN = [0x55, 0x04, 0x03],
  OID_ECDSA_SHA256 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02],
  OID_ECDSA_SHA384 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x03],
  OID_KEY_USAGE = [0x55, 0x1d, 0x0f],
  OID_SAN = [0x55, 0x1d, 0x11],
  OID_BC = [0x55, 0x1d, 0x13],
  utcTimeNode = (date) => {
    const pad = (n) => String(n).padStart(2, '0'),
      text =
        String(date.getUTCFullYear()).slice(-2) +
        pad(date.getUTCMonth() + 1) +
        pad(date.getUTCDate()) +
        pad(date.getUTCHours()) +
        pad(date.getUTCMinutes()) +
        pad(date.getUTCSeconds()) +
        'Z'
    return derTag(0x17, utf8(text))
  },
  p1363ToDer = (sig) => {
    const half = sig.length / 2
    return derSeq([derInt(sig.subarray(0, half)), derInt(sig.subarray(half))])
  },
  makeCertPem = async (
    subject_cn,
    issuer_cn,
    subject_pub,
    issuer_priv,
    not_before,
    not_after,
    is_ca,
    san_li = [],
    include_bc = true
  ) => {
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', subject_pub)),
      dn = (cn) => derSeq([derSet([derSeq([derOid(OID_CN), derUtf8(cn)])])]),
      ext_li = []
    if (include_bc) {
      const bc_val = is_ca ? derSeq([derTag(0x01, Uint8Array.of(0xff))]) : derSeq([])
      ext_li.push(derSeq([derOid(OID_BC), derTag(0x01, Uint8Array.of(0xff)), derOctet(bc_val)]))
    }
    if (san_li.length) {
      const dns_li = san_li.map((name) => derTag(0x82, utf8(name)))
      ext_li.push(derSeq([derOid(OID_SAN), derOctet(derSeq(dns_li))]))
    }
    const sig_alg = derSeq([derOid(OID_ECDSA_SHA256)]),
      tbs_parts = [
        derTag(0xa0, derInt(Uint8Array.of(2))),
        derInt(Uint8Array.of(1, 2, 3)),
        sig_alg,
        dn(issuer_cn),
        derSeq([utcTimeNode(not_before), utcTimeNode(not_after)]),
        dn(subject_cn),
        derReadRaw(spki)
      ]
    if (ext_li.length) tbs_parts.push(derTag(0xa3, derSeq(ext_li)))
    const tbs = derSeq(tbs_parts),
      sig_raw = new Uint8Array(
        await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, issuer_priv, tbs)
      ),
      cert_der = derSeq([tbs, sig_alg, derBitStr(p1363ToDer(sig_raw))])
    return derToPem(cert_der, 'CERTIFICATE')
  },
  derReadRaw = (bytes) => {
    const node = derRead(bytes, 0)
    return derTag(node[DER_TAG], bytes.subarray(node[DER_START], node[DER_END]))
  }

test('domain normalization, wildcard/single-label matching, and TXT formatting', () => {
  expect(domainClean('  Example.ORG.. ')).toBe('example.org')
  expect(domainMatch('example.org', 'a.example.org')).toBe(true)
  expect(domainMatch('example.org', 'a.b.example.org')).toBe(false)
  expect(domainMatch('example.org', 'example.org.')).toBe(true)
  expect(domainMatch('', 'example.org')).toBe(false)

  expect(domainSanMatch('*.example.org', 'api.example.org')).toBe(true)
  expect(domainSanMatch('*.example.org', 'example.org')).toBe(false)
  expect(domainSanMatch('*.example.org', 'a.b.example.org')).toBe(false)
  expect(domainSanMatch('example.org', 'EXAMPLE.ORG.')).toBe(true)

  const value = 'a'.repeat(300),
    formatted = txtFormat(value)
  expect(formatted).toContain('"')
  expect(formatted.replaceAll('"', '').replaceAll(' ', '')).toBe(value)
  expect(txtFormat('"short"')).toBe('"short"')
})

test('time parsing, minutes conversion, and renewal window calculations', () => {
  expect(expires('2027-03-21T00:00:00Z', 'Z')).toBe(Date.UTC(2027, 2, 21))
  expect(expires('2027-03-21 08:00:00', '+08:00')).toBe(Date.UTC(2027, 2, 21, 0))
  expect(expires('2027-02-30T00:00:00Z', 'Z')).toBeNull()
  expect(expires('', 'Z')).toBeNull()

  expect(MIN_PER_DAY).toBe(1440)
  expect(nowMin(0)).toBe(0)
  expect(nowMin(59999)).toBe(0)
  expect(nowMin(60000)).toBe(1)
  const ninety = 90 * MIN_PER_DAY
  expect(renewAt(0, ninety)).toBe(ninety - Math.ceil(ninety / 10))
  expect(renewAt(0, 3 * MIN_PER_DAY)).toBe(2 * MIN_PER_DAY)
  expect(renewAt(0, 400 * MIN_PER_DAY)).toBe(400 * MIN_PER_DAY - 10 * MIN_PER_DAY)

  const start_ms = Date.UTC(2026, 0, 1),
    end_ms = start_ms + 90 * 86400_000
  expect(certNeedsRenew(start_ms, end_ms, start_ms + 80 * 86400_000)).toBe(false)
  expect(certNeedsRenew(start_ms, end_ms, start_ms + 81 * 86400_000)).toBe(true)
})

test('DER codec, encoding helpers, and fixture X.509 certificate metadata', async () => {
  expect(hex(Uint8Array.of(0, 15, 255))).toBe('000fff')
  expect(derOidStr(Uint8Array.of(0x55, 0x1d, 0x11))).toBe('2.5.29.17')
  expect(derOidStr(Uint8Array.of(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02))).toBe(
    '1.2.840.10045.4.3.2'
  )

  const bytes = Uint8Array.of(1, 2, 3, 250),
    encoded = b64uEncode(bytes)
  expect(encoded.includes('=')).toBe(false)
  expect([...b64uDecode(encoded)]).toEqual([...bytes])
  expect(await sha256B64u('abc')).toBe('ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0')

  const short_buf = derTag(0x04, Uint8Array.of(1, 2, 3))
  expect([...short_buf]).toEqual([0x04, 0x03, 1, 2, 3])
  expect(derRead(short_buf, 0)).toEqual([0x04, 2, 5, 5])
  const long_buf = derTag(0x04, new Uint8Array(200))
  expect([...long_buf.subarray(0, 3)]).toEqual([0x04, 0x81, 200])
  expect([...derInt(Uint8Array.of(0, 0, 0x7f))]).toEqual([0x02, 0x01, 0x7f])
  expect([...derInt(Uint8Array.of(0x80))]).toEqual([0x02, 0x02, 0x00, 0x80])
  expect(() => derRead(Uint8Array.of(0x04), 0)).toThrow('Truncated DER')
  expect(() => derRead(Uint8Array.of(0x04, 0x80), 0)).toThrow('Invalid DER length')
  expect(() => derRead(Uint8Array.of(0x04, 0x84, 0x80, 0x00, 0x00, 0x01, 0x00), 0)).toThrow(
    'Truncated DER'
  )
  expect(() => derRead(Uint8Array.of(0x04, 0x84, 0xff, 0xff, 0xff, 0xff, 0x00), 0)).toThrow(
    'Truncated DER'
  )

  const seq = derSeq([
      derInt(Uint8Array.of(7)),
      derSet([derUtf8('a'), derOctet(Uint8Array.of(1))]),
      derBitStr(Uint8Array.of(0xab)),
      derOid([0x55, 0x04, 0x03])
    ]),
    root = derRead(seq, 0)
  expect(derChildLi(seq, root[1], root[2]).map((node) => node[0])).toEqual([0x02, 0x31, 0x03, 0x06])

  const pem = readFileSync(import.meta.dirname + '/fixture/leaf.pem', 'utf8')
  expect(await certFingerprint(pem)).toBe(
    '518a77cbd2274e46bf478eda20a7d239b51dd795e267f7b55b6e16b04732a439'
  )
  const validity = certValidity(pem)
  expect(validity[CERT_START_MS]).toBe(Date.UTC(2026, 11, 27, 15, 19, 9))
  expect(validity[CERT_END_MS]).toBe(Date.UTC(2036, 11, 24, 15, 19, 9))
  expect(await certChainVerify(pem, Date.UTC(2028, 0, 1))).toEqual([CHAIN_OK, 1])
})

test('certSanLi and certChainVerify validate SAN, validity, issuer links, BasicConstraints, and signatures', async () => {
  const ca_pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify'
    ]),
    leaf_pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify'
    ]),
    other_pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify'
    ]),
    t0 = new Date('2026-01-01T00:00:00Z'),
    t1 = new Date('2027-01-01T00:00:00Z'),
    now_ok = Date.UTC(2026, 6, 1),
    ca_pem = await makeCertPem(
      'Root CA',
      'Root CA',
      ca_pair.publicKey,
      ca_pair.privateKey,
      t0,
      t1,
      true
    ),
    leaf_pem = await makeCertPem(
      'example.org',
      'Root CA',
      leaf_pair.publicKey,
      ca_pair.privateKey,
      t0,
      t1,
      false,
      ['example.org', '*.example.org']
    ),
    chain = leaf_pem + ca_pem

  expect(pemLi(chain).length).toBe(2)
  expect(certSanLi(chain)).toEqual(['example.org', '*.example.org'])
  expect(await certChainVerify(chain, now_ok, 'api.example.org')).toEqual([CHAIN_OK, 2])
  expect(await certChainVerify('', now_ok)).toEqual([CHAIN_ERR_EMPTY, 0])
  expect(await certChainVerify(chain, Date.UTC(2025, 0, 1))).toEqual([CHAIN_ERR_NOT_YET_VALID, 0])
  expect(await certChainVerify(chain, Date.UTC(2028, 0, 1))).toEqual([CHAIN_ERR_EXPIRED, 0])
  expect(await certChainVerify(chain, now_ok, 'other.org')).toEqual([CHAIN_ERR_DOMAIN, 0])

  const non_ca = await makeCertPem(
    'Root CA',
    'Root CA',
    ca_pair.publicKey,
    ca_pair.privateKey,
    t0,
    t1,
    false
  )
  expect(await certChainVerify(leaf_pem + non_ca, now_ok)).toEqual([CHAIN_ERR_CA_BASIC, 1])

  const wrong_issuer = await makeCertPem(
    'Other CA',
    'Other CA',
    ca_pair.publicKey,
    ca_pair.privateKey,
    t0,
    t1,
    true
  )
  expect(await certChainVerify(leaf_pem + wrong_issuer, now_ok)).toEqual([CHAIN_ERR_LINK, 0])

  const bad_sig_leaf = await makeCertPem(
    'example.org',
    'Root CA',
    leaf_pair.publicKey,
    other_pair.privateKey,
    t0,
    t1,
    false,
    ['example.org']
  )
  expect(await certChainVerify(bad_sig_leaf + ca_pem, now_ok)).toEqual([CHAIN_ERR_SIG, 0])

  const unknown_oid_cert = async (subject_cn, issuer_cn, pub, sig_oid_bytes) => {
      const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pub)),
        dn = (cn) => derSeq([derSet([derSeq([derOid(OID_CN), derUtf8(cn)])])]),
        sig_alg = derSeq([derOid(sig_oid_bytes)]),
        tbs = derSeq([
          derTag(0xa0, derInt(Uint8Array.of(2))),
          derInt(Uint8Array.of(9)),
          sig_alg,
          dn(issuer_cn),
          derSeq([utcTimeNode(t0), utcTimeNode(t1)]),
          dn(subject_cn),
          derReadRaw(spki)
        ])
      return derToPem(derSeq([tbs, sig_alg, derBitStr(Uint8Array.of(1, 2, 3))]), 'CERTIFICATE')
    },
    unknown_oid = [0x2b, 0x65, 0x70],
    unknown_leaf = await unknown_oid_cert(
      'example.org',
      'Root CA',
      leaf_pair.publicKey,
      unknown_oid
    ),
    unknown_self = await unknown_oid_cert('Self CA', 'Self CA', ca_pair.publicKey, unknown_oid)
  expect(await certChainVerify(unknown_leaf + ca_pem, now_ok)).toEqual([CHAIN_ERR_SIG, 0])
  expect(await certChainVerify(unknown_self, now_ok)).toEqual([CHAIN_ERR_SIG, 0])

  const spki_ec_p256 = new Uint8Array(await crypto.subtle.exportKey('spki', ca_pair.publicKey)),
    unknown_curve_spki = derSeq([
      derSeq([
        derOid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]),
        derOid([0x2b, 0x24, 0x03, 0x03, 0x02, 0x08, 0x01, 0x01, 0x07])
      ]),
      derBitStr(spki_ec_p256.subarray(27))
    ]),
    dn = (cn) => derSeq([derSet([derSeq([derOid(OID_CN), derUtf8(cn)])])]),
    ca_sig_alg = derSeq([derOid(OID_ECDSA_SHA256)]),
    bad_curve_ca_tbs = derSeq([
      derTag(0xa0, derInt(Uint8Array.of(2))),
      derInt(Uint8Array.of(10)),
      ca_sig_alg,
      dn('Root CA'),
      derSeq([utcTimeNode(t0), utcTimeNode(t1)]),
      dn('Root CA'),
      unknown_curve_spki,
      derTag(
        0xa3,
        derSeq([
          derSeq([
            derOid(OID_BC),
            derTag(0x01, Uint8Array.of(0xff)),
            derOctet(derSeq([derTag(0x01, Uint8Array.of(0xff))]))
          ])
        ])
      )
    ]),
    bad_curve_ca_pem = derToPem(
      derSeq([
        bad_curve_ca_tbs,
        ca_sig_alg,
        derBitStr(Uint8Array.of(0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01))
      ]),
      'CERTIFICATE'
    )
  expect(await certChainVerify(leaf_pem + bad_curve_ca_pem, now_ok)).toEqual([CHAIN_ERR_SIG, 0])
})

test('certTbsParse and certChainVerify reject malformed times, DER boundary violations, alg mismatches, and missing keyCertSign', async () => {
  const ca_pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify'
    ]),
    inter_pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify'
    ]),
    leaf_pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify'
    ]),
    t0 = new Date('2026-01-01T00:00:00Z'),
    t1 = new Date('2027-01-01T00:00:00Z'),
    now_ok = Date.UTC(2026, 6, 1),
    dn = (cn) => derSeq([derSet([derSeq([derOid(OID_CN), derUtf8(cn)])])]),
    sig_alg = derSeq([derOid(OID_ECDSA_SHA256)]),
    buildTbs = async (subject_cn, issuer_cn, pub, validity_seq, ext_li = []) => {
      const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pub)),
        parts = [
          derTag(0xa0, derInt(Uint8Array.of(2))),
          derInt(Uint8Array.of(1)),
          sig_alg,
          dn(issuer_cn),
          validity_seq,
          dn(subject_cn),
          derReadRaw(spki)
        ]
      if (ext_li.length) parts.push(derTag(0xa3, derSeq(ext_li)))
      return derSeq(parts)
    },
    signCertPem = async (tbs, signer_priv, outer_sig_alg = sig_alg) => {
      const sig_raw = new Uint8Array(
        await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer_priv, tbs)
      )
      return derToPem(derSeq([tbs, outer_sig_alg, derBitStr(p1363ToDer(sig_raw))]), 'CERTIFICATE')
    }

  for (const [tag, bad_text] of [
    [0x17, '26xx01000000Z'],
    [0x17, '260101000000'],
    [0x17, '2601010000Z'],
    [0x17, '20260101000000Z'],
    [0x17, '260230000000Z'],
    [0x18, '2026ab01000000Z'],
    [0x18, '20260101000000'],
    [0x18, '202601010000Z']
  ]) {
    const bad_tbs = await buildTbs(
        'bad.example.org',
        'bad.example.org',
        leaf_pair.publicKey,
        derSeq([derTag(tag, utf8(bad_text)), utcTimeNode(t1)])
      ),
      bad_pem = await signCertPem(bad_tbs, leaf_pair.privateKey)
    expect(() => certValidity(bad_pem)).toThrow()
    await expect(certChainVerify(bad_pem, now_ok)).rejects.toThrow()
  }

  const gen_tbs = await buildTbs(
      'gen.example.org',
      'gen.example.org',
      leaf_pair.publicKey,
      derSeq([derTag(0x18, utf8('20260101000000Z')), derTag(0x18, utf8('20500101000000Z'))])
    ),
    gen_pem = await signCertPem(gen_tbs, leaf_pair.privateKey)
  expect(certValidity(gen_pem)).toEqual([
    Date.UTC(2026, 0, 1, 0, 0, 0),
    Date.UTC(2050, 0, 1, 0, 0, 0)
  ])
  expect(await certChainVerify(gen_pem, now_ok)).toEqual([CHAIN_OK, 1])

  const valid_tbs = await buildTbs(
      'example.org',
      'example.org',
      leaf_pair.publicKey,
      derSeq([utcTimeNode(t0), utcTimeNode(t1)])
    ),
    valid_sig = p1363ToDer(
      new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          leaf_pair.privateKey,
          valid_tbs
        )
      )
    ),
    nonzero_unused_pem = derToPem(
      derSeq([valid_tbs, sig_alg, derTag(0x03, Uint8Array.of(1, ...valid_sig))]),
      'CERTIFICATE'
    ),
    wrong_sig_tag_pem = derToPem(derSeq([valid_tbs, sig_alg, derOctet(valid_sig)]), 'CERTIFICATE'),
    two_parts_pem = derToPem(derSeq([valid_tbs, sig_alg]), 'CERTIFICATE'),
    valid_cert_der = derSeq([valid_tbs, sig_alg, derBitStr(valid_sig)]),
    trailing_garbage = new Uint8Array(valid_cert_der.length + 2)
  trailing_garbage.set(valid_cert_der, 0)
  trailing_garbage.set([0x05, 0x00], valid_cert_der.length)
  const trailing_pem = derToPem(trailing_garbage, 'CERTIFICATE'),
    bad_ext_tbs = await buildTbs(
      'example.org',
      'example.org',
      leaf_pair.publicKey,
      derSeq([utcTimeNode(t0), utcTimeNode(t1)]),
      [derSeq([derOid(OID_BC), derSeq([derTag(0x01, Uint8Array.of(0xff))])])]
    ),
    bad_ext_pem = await signCertPem(bad_ext_tbs, leaf_pair.privateKey)

  for (const bad_der_pem of [
    nonzero_unused_pem,
    wrong_sig_tag_pem,
    two_parts_pem,
    trailing_pem,
    bad_ext_pem
  ]) {
    expect(() => certValidity(bad_der_pem)).toThrow()
    await expect(certChainVerify(bad_der_pem, now_ok)).rejects.toThrow()
  }

  const alg_mismatch_pem = await signCertPem(
    valid_tbs,
    leaf_pair.privateKey,
    derSeq([derOid(OID_ECDSA_SHA384)])
  )
  expect(await certChainVerify(alg_mismatch_pem, now_ok)).toEqual([CHAIN_ERR_SIG, 0])

  const root_pem = await makeCertPem(
      'Root CA',
      'Root CA',
      ca_pair.publicKey,
      ca_pair.privateKey,
      t0,
      t1,
      true
    ),
    leaf_pem = await makeCertPem(
      'leaf.example.org',
      'Inter CA',
      leaf_pair.publicKey,
      inter_pair.privateKey,
      t0,
      t1,
      false,
      ['leaf.example.org']
    ),
    makeInterCa = async (ku_bytes) => {
      const tbs = await buildTbs(
        'Inter CA',
        'Root CA',
        inter_pair.publicKey,
        derSeq([utcTimeNode(t0), utcTimeNode(t1)]),
        [
          derSeq([
            derOid(OID_BC),
            derTag(0x01, Uint8Array.of(0xff)),
            derOctet(derSeq([derTag(0x01, Uint8Array.of(0xff))]))
          ]),
          derSeq([
            derOid(OID_KEY_USAGE),
            derTag(0x01, Uint8Array.of(0xff)),
            derOctet(derTag(0x03, ku_bytes))
          ])
        ]
      )
      return signCertPem(tbs, ca_pair.privateKey)
    },
    inter_ok = await makeInterCa(Uint8Array.of(2, 0x04)),
    inter_no_cert_sign = await makeInterCa(Uint8Array.of(7, 0x80)),
    inter_unused_bit5 = await makeInterCa(Uint8Array.of(3, 0x04))

  expect(await certChainVerify(leaf_pem + inter_ok + root_pem, now_ok, 'leaf.example.org')).toEqual(
    [CHAIN_OK, 3]
  )
  expect(
    await certChainVerify(leaf_pem + inter_no_cert_sign + root_pem, now_ok, 'leaf.example.org')
  ).toEqual([CHAIN_ERR_CA_BASIC, 1])
  expect(
    await certChainVerify(leaf_pem + inter_unused_bit5 + root_pem, now_ok, 'leaf.example.org')
  ).toEqual([CHAIN_ERR_CA_BASIC, 1])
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
        input: 'virtual:x509-probe',
        platform: 'browser',
        plugins: [
          {
            name: 'probe',
            resolveId: (id) => (id === 'virtual:x509-probe' ? virtual_id : null),
            load: (id) => (id === virtual_id ? code : null)
          }
        ]
      })
      const { output } = await bundle.generate({ format: 'esm', codeSplitting: false })
      return Object.keys(output[0].modules).map((p) => p.replaceAll('\\', '/'))
    },
    domain_mods = await bundleOne(
      'import { domainClean } from "@anydb.run/x509/domain"; export default domainClean\n'
    ),
    time_mods = await bundleOne(
      'import { renewAt } from "@anydb.run/x509/time"; export default renewAt\n'
    )
  expect(domain_mods.some((p) => p.endsWith('/x509/src/domain.js'))).toBe(true)
  expect(domain_mods.some((p) => p.endsWith('/x509/src/x509.js'))).toBe(false)
  expect(time_mods.some((p) => p.endsWith('/x509/src/time.js'))).toBe(true)
  expect(time_mods.some((p) => p.endsWith('/x509/src/der.js'))).toBe(false)
})
