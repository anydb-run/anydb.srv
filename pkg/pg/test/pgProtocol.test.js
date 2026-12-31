import { expect, test } from 'bun:test'

import {
  dataRowDecode,
  describeEncode,
  frameExtract,
  rowDescriptionDecode,
  syncEncode,
  bindEncode,
  parseEncode,
  executeEncode
} from '../pgWire.js'
import {
  md5PasswordCreate,
  scramFirstCreate,
  scramContinue,
  scramNonceCreate,
  scramVerify
} from '../pgAuth.js'
import {
  valDecode,
  paramEncode,
  OID_BYTEA,
  OID_HASH16,
  OID_HASH32,
  OID_INT4,
  OID_INT8,
  OID_FLOAT8,
  OID_TEXT,
  FMT_BINARY,
  FMT_TEXT
} from '../pgType.js'
import { base64Dec, base64Enc, byteConcat, cstringEnc, utf8Dec, utf8Enc } from '../pgUtil.js'
import { PG_OPT_SSL, SSL_REQUIRE } from '../pgOpt.js'
import { pgTargetOptResolve } from '../pgUrl.js'
import { pgConnOpen, CONN_EXTENDED, CONN_SIMPLE } from '../pgConn.js'
import { sockNodeConnect } from '../sockNode.js'

const pg_url = process.env.ANYDB_PG_TEST_URL

test('number parameters bind as int4, then int8 up to the safe range, then float8', () => {
  const bind = (val) => {
      const [oid, fmt, bytes] = paramEncode(val)
      return [oid, fmt, bytes === null ? null : utf8Dec.decode(bytes)]
    },
    edge_li = [
      [0, OID_INT4, '0'],
      [2147483647, OID_INT4, '2147483647'],
      [-2147483648, OID_INT4, '-2147483648'],
      [2147483648, OID_INT8, '2147483648'],
      [-2147483649, OID_INT8, '-2147483649'],
      [9007199254740991, OID_INT8, '9007199254740991'],
      [-9007199254740991, OID_INT8, '-9007199254740991'],
      [9007199254740992, OID_FLOAT8, '9007199254740992'],
      [1.5, OID_FLOAT8, '1.5'],
      [1e21, OID_FLOAT8, '1e+21']
    ]
  edge_li.forEach(([val, oid, text]) => expect(bind(val)).toEqual([oid, FMT_TEXT, text]))
})

if (pg_url) {
  test('integers past int4 travel as int8 and float8 on real PostgreSQL', async () => {
    await using conn = await pgConnOpen(sockNodeConnect, pgTargetOptResolve(pg_url, []))
    const res = await conn[CONN_EXTENDED]('SELECT $1, $2, $3', [1, 2147483648, 2.5])
    expect(res[1]).toEqual([[1, 2147483648, 2.5]])
    const simple = await conn[CONN_SIMPLE]('SELECT 1')
    expect(simple.length).toBe(1)
    expect(simple[0][1]).toEqual([[1]])
  })

  test('a refused TLS requirement fails the handshake against a non-TLS server', async () => {
    await expect(
      pgConnOpen(sockNodeConnect, pgTargetOptResolve(pg_url, [[PG_OPT_SSL, SSL_REQUIRE]]))
    ).rejects.toThrow('postgres server refused TLS')
  })
}

test('MD5, base64, SCRAM helpers and type codecs match PostgreSQL semantics', async () => {
  expect(md5PasswordCreate('postgres', 'secret', new Uint8Array([9, 8, 7, 6]))).toBe(
    'md5' +
      (await import('../pgUtil.js')).md5Hex(
        byteConcat([
          utf8Enc.encode((await import('../pgUtil.js')).md5Hex('secretpostgres')),
          new Uint8Array([9, 8, 7, 6])
        ])
      )
  )
  expect(base64Enc(utf8Enc.encode('n,,'))).toBe('biws')
  expect(base64Dec('biws').length).toBe(3)
  expect(valDecode(OID_INT4, FMT_TEXT, utf8Enc.encode('42'))).toBe(42)
  expect(valDecode(OID_BYTEA, FMT_BINARY, new Uint8Array([0, 255, 16]))).toEqual(
    new Uint8Array([0, 255, 16])
  )
  expect(valDecode(OID_BYTEA, FMT_TEXT, utf8Enc.encode('\\x00ff10'))).toEqual(
    new Uint8Array([0, 255, 16])
  )
  const h16 = new Uint8Array(16).fill(0xab),
    h32 = new Uint8Array(32).fill(0xcd)
  expect(valDecode(OID_HASH16, FMT_BINARY, h16)).toEqual(h16)
  expect(valDecode(OID_HASH16, FMT_TEXT, utf8Enc.encode('\\x' + h16.toHex()))).toEqual(h16)
  expect(valDecode(OID_HASH32, FMT_BINARY, h32)).toEqual(h32)
  expect(valDecode(OID_HASH32, FMT_TEXT, utf8Enc.encode('\\x' + h32.toHex()))).toEqual(h32)
  expect(paramEncode(new Uint8Array([1, 2]))).toEqual([17, FMT_BINARY, new Uint8Array([1, 2])])
  expect(paramEncode(null)).toEqual([0, FMT_TEXT, null])
  expect(parseEncode('', 'select $1', [OID_TEXT])[0]).toBe(80)
  expect(bindEncode('', '', [1], [new Uint8Array([1, 2])], [0])[0]).toBe(66)
  expect(describeEncode(80, '')[0]).toBe(68)
  expect(executeEncode('', 0)[0]).toBe(69)
  expect(syncEncode()[0]).toBe(83)
})

test('frame extraction handles fragmented and coalesced backend frames', () => {
  const msg1 = byteConcat([
      new Uint8Array([68]),
      new Uint8Array([0, 0, 0, 10]),
      new Uint8Array([0, 1, 0, 0, 0, 0])
    ]),
    msg2 = byteConcat([new Uint8Array([90]), new Uint8Array([0, 0, 0, 5]), new Uint8Array([73])]),
    all = byteConcat([msg1, msg2])
  let carry = new Uint8Array(0),
    out = []
  for (let i = 0; i < all.length; ++i) {
    const [part, rest] = frameExtract(carry, all.subarray(i, i + 1))
    carry = rest
    out.push(...part)
  }
  expect(out.length).toBe(2)
  expect(dataRowDecode(out[0][1]).length).toBe(1)
  expect(
    rowDescriptionDecode(
      byteConcat([
        new Uint8Array([0, 1]),
        cstringEnc('x'),
        new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 23, 0, 0, 0, 0, 0, 0, 0, 0, 0])
      ])
    )[0][0]
  ).toBe('x')
  const [a, b] = frameExtract(new Uint8Array(0), all)
  expect(a.length).toBe(2)
  expect(b.length).toBe(0)
})

test('SCRAM-SHA-256 client and server-side math agree', async () => {
  const nonce = scramNonceCreate(),
    [bare, full] = scramFirstCreate(nonce),
    salt = new Uint8Array([1, 2, 3, 4]),
    server_first = 'r=' + nonce + 'server,s=' + base64Enc(salt) + ',i=4096'
  expect(full.startsWith('n,,n=*,r=')).toBe(true)
  const [client_final, sig] = await scramContinue('secret', bare, server_first, 'n,,', nonce)
  expect(client_final.includes('c=biws')).toBe(true)
  expect(sig.length > 0).toBe(true)
  scramVerify('v=' + sig, sig)
  expect(() => scramVerify('v=bad', sig)).toThrow()
})
