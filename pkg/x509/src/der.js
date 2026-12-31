// Pure JS ASN.1 DER decoder and encoder primitives.
import { utf8 } from './encoding.js'

const derConcat = (part_li) => {
    let total = 0
    for (let i = 0; i < part_li.length; ++i) total += part_li[i].length
    const out = new Uint8Array(total)
    let off = 0
    for (let i = 0; i < part_li.length; ++i) {
      out.set(part_li[i], off)
      off += part_li[i].length
    }
    return out
  },
  derLen = (len) => {
    if (len < 0x80) return Uint8Array.of(len)
    const byte_li = []
    let n = len
    while (n > 0) {
      byte_li.unshift(n & 0xff)
      n >>>= 8
    }
    return Uint8Array.of(0x80 | byte_li.length, ...byte_li)
  }

export const DER_TAG = 0,
  DER_START = 1,
  DER_END = 2,
  DER_NEXT = 3,
  derRead = (buf, offset) => {
    const tag = buf[offset],
      len_byte = buf[offset + 1]
    if (len_byte === undefined) throw Error('Truncated DER')
    if (len_byte < 0x80) {
      const start = offset + 2,
        end = start + len_byte
      if (end > buf.length) throw Error('Truncated DER')
      return [tag, start, end, end]
    }
    const count = len_byte & 0x7f
    if (!count || count > 4 || offset + 2 + count > buf.length) throw Error('Invalid DER length')
    let len = 0
    for (let i = 0; i < count; ++i) len = len * 256 + buf[offset + 2 + i]
    const start = offset + 2 + count,
      end = start + len
    if (len < 0 || end > buf.length) throw Error('Truncated DER')
    return [tag, start, end, end]
  },
  derChildLi = (buf, start, end) => {
    const out_li = []
    let pos = start
    while (pos < end) {
      const node = derRead(buf, pos)
      out_li.push(node)
      pos = node[DER_NEXT]
    }
    if (pos !== end) throw Error('Invalid DER children')
    return out_li
  },
  derTag = (tag, body) => derConcat([Uint8Array.of(tag), derLen(body.length), body]),
  derSeq = (part_li) => derTag(0x30, derConcat(part_li)),
  derSet = (part_li) => derTag(0x31, derConcat(part_li)),
  derInt = (raw_bytes) => {
    let start = 0
    while (start < raw_bytes.length - 1 && raw_bytes[start] === 0) ++start
    const body = raw_bytes.subarray(start),
      padded = body[0] >= 0x80 ? derConcat([Uint8Array.of(0), body]) : body
    return derTag(0x02, padded)
  },
  derBitStr = (bytes) => derTag(0x03, derConcat([Uint8Array.of(0), bytes])),
  derOctet = (bytes) => derTag(0x04, bytes),
  derUtf8 = (str) => derTag(0x0c, utf8(str)),
  derOid = (oid_bytes) => derTag(0x06, Uint8Array.from(oid_bytes)),
  derOidStr = (bytes) => {
    if (!bytes.length) return ''
    const arc_li = [Math.floor(bytes[0] / 40), bytes[0] % 40]
    let val = 0
    for (let i = 1; i < bytes.length; ++i) {
      const byte = bytes[i]
      val = val * 128 + (byte & 0x7f)
      if ((byte & 0x80) === 0) {
        arc_li.push(val)
        val = 0
      }
    }
    return arc_li.join('.')
  }
