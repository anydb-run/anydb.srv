// Pure JS/WebCrypto X.509 certificate parser, SAN reader, SHA-256 fingerprint, and chain verifier.
import { DER_END, DER_NEXT, DER_START, DER_TAG, derChildLi, derOidStr, derRead } from './der.js'
import { domainSanMatch } from './domain.js'
import { hex, pemFirst, pemLi, pemToDer, sha256Bytes, textDecode } from './encoding.js'

const OID_SAN = '2.5.29.17',
  OID_KEY_USAGE = '2.5.29.15',
  OID_BASIC_CONSTRAINTS = '2.5.29.19',
  OID_RSA_SHA256 = '1.2.840.113549.1.1.11',
  OID_RSA_SHA384 = '1.2.840.113549.1.1.12',
  OID_RSA_SHA512 = '1.2.840.113549.1.1.13',
  OID_ECDSA_SHA256 = '1.2.840.10045.4.3.2',
  OID_ECDSA_SHA384 = '1.2.840.10045.4.3.3',
  OID_ECDSA_SHA512 = '1.2.840.10045.4.3.4',
  OID_P256 = '1.2.840.10045.3.1.7',
  OID_P384 = '1.3.132.0.34',
  OID_P521 = '1.3.132.0.35',
  RSA_HASH_MAP = new Map([
    [OID_RSA_SHA256, 'SHA-256'],
    [OID_RSA_SHA384, 'SHA-384'],
    [OID_RSA_SHA512, 'SHA-512']
  ]),
  ECDSA_HASH_MAP = new Map([
    [OID_ECDSA_SHA256, 'SHA-256'],
    [OID_ECDSA_SHA384, 'SHA-384'],
    [OID_ECDSA_SHA512, 'SHA-512']
  ]),
  CURVE_MAP = new Map([
    [OID_P256, ['P-256', 32]],
    [OID_P384, ['P-384', 48]],
    [OID_P521, ['P-521', 66]]
  ]),
  UTC_TIME_RE = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/,
  GEN_TIME_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/,
  utcDateMs = (year, month, day, hour, minute, second, raw) => {
    if (
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    )
      throw Error('Invalid X.509 time: ' + raw)
    const ms = Date.UTC(year, month - 1, day, hour, minute, second)
    if (!Number.isFinite(ms)) throw Error('Invalid X.509 time: ' + raw)
    return ms
  },
  parseTimeNode = (der, node) => {
    const tag = node[DER_TAG],
      text = textDecode(der.subarray(node[DER_START], node[DER_END]))
    if (tag === 0x17) {
      const match = UTC_TIME_RE.exec(text)
      if (!match) throw Error('Invalid X.509 UTCTime: ' + text)
      const yy = Number(match[1]),
        year = yy >= 50 ? 1900 + yy : 2000 + yy
      return utcDateMs(
        year,
        Number(match[2]),
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
        Number(match[6]),
        text
      )
    }
    if (tag === 0x18) {
      const match = GEN_TIME_RE.exec(text)
      if (!match) throw Error('Invalid X.509 GeneralizedTime: ' + text)
      return utcDateMs(
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
        Number(match[6]),
        text
      )
    }
    throw Error('Unsupported X.509 time tag: ' + tag)
  },
  bytesEq = (left, right) => {
    if (left.length !== right.length) return false
    for (let i = 0; i < left.length; ++i) if (left[i] !== right[i]) return false
    return true
  },
  formatIp = (bytes) => {
    if (bytes.length === 4) return bytes.join('.')
    if (bytes.length === 16) {
      const seg_li = []
      for (let i = 0; i < 16; i += 2) seg_li.push(((bytes[i] << 8) | bytes[i + 1]).toString(16))
      return seg_li.join(':')
    }
    return hex(bytes)
  },
  certTbsParse = (der) => {
    const cert = derRead(der, 0)
    if (cert[DER_TAG] !== 0x30 || cert[DER_NEXT] !== der.length)
      throw Error('Invalid X.509 certificate envelope')
    const cert_parts = derChildLi(der, cert[DER_START], cert[DER_END])
    if (cert_parts.length !== 3) throw Error('Invalid X.509 certificate structure')
    const [tbs_node, sig_alg_node, sig_val_node] = cert_parts
    if (tbs_node[DER_TAG] !== 0x30 || sig_alg_node[DER_TAG] !== 0x30)
      throw Error('Invalid X.509 certificate field tag')
    if (sig_val_node[DER_TAG] !== 0x03)
      throw Error('Invalid X.509 signature BIT STRING tag: ' + sig_val_node[DER_TAG])
    const sig_bit_start = sig_val_node[DER_START],
      sig_bit_end = sig_val_node[DER_END]
    if (sig_bit_end <= sig_bit_start || der[sig_bit_start] !== 0)
      throw Error('Invalid X.509 signature BIT STRING unused bits')
    const field_li = derChildLi(der, tbs_node[DER_START], tbs_node[DER_END]),
      has_ver = field_li[0]?.[DER_TAG] === 0xa0,
      offset = has_ver ? 1 : 0
    if (field_li.length < offset + 6) throw Error('Invalid X.509 TBSCertificate')
    let version = 0
    if (has_ver) {
      const ver_li = derChildLi(der, field_li[0][DER_START], field_li[0][DER_END])
      if (
        ver_li.length !== 1 ||
        ver_li[0][DER_TAG] !== 0x02 ||
        ver_li[0][DER_END] - ver_li[0][DER_START] !== 1
      )
        throw Error('Invalid X.509 version')
      version = der[ver_li[0][DER_START]]
    }
    const tbs_sig_node = field_li[offset + 1],
      issuer_node = field_li[offset + 2],
      validity_node = field_li[offset + 3],
      subject_node = field_li[offset + 4],
      spki_node = field_li[offset + 5]
    if (tbs_sig_node[DER_TAG] !== 0x30 || validity_node[DER_TAG] !== 0x30)
      throw Error('Invalid X.509 TBSCertificate field tag')
    const ext_wrap = field_li.slice(offset + 6).find((node) => node[DER_TAG] === 0xa3),
      issuer_raw = der.subarray(issuer_node[DER_START], issuer_node[DER_END]),
      subject_raw = der.subarray(subject_node[DER_START], subject_node[DER_END]),
      validity_parts = derChildLi(der, validity_node[DER_START], validity_node[DER_END])
    if (validity_parts.length !== 2) throw Error('Invalid X.509 validity')
    const [not_before, not_after] = validity_parts,
      ext_li = []
    if (ext_wrap) {
      const wrap_li = derChildLi(der, ext_wrap[DER_START], ext_wrap[DER_END])
      if (wrap_li.length !== 1 || wrap_li[0][DER_TAG] !== 0x30)
        throw Error('Invalid X.509 extensions wrapper')
      const ext_seq = wrap_li[0],
        seen_oid = new Set()
      for (const ext of derChildLi(der, ext_seq[DER_START], ext_seq[DER_END])) {
        if (ext[DER_TAG] !== 0x30) throw Error('Invalid X.509 extension sequence')
        const parts = derChildLi(der, ext[DER_START], ext[DER_END])
        if (parts.length !== 2 && parts.length !== 3) throw Error('Invalid X.509 extension')
        if (parts[0][DER_TAG] !== 0x06) throw Error('Invalid X.509 extension OID')
        if (parts.length === 3 && parts[1][DER_TAG] !== 0x01)
          throw Error('Invalid X.509 extension critical flag')
        const val_node = parts[parts.length - 1]
        if (val_node[DER_TAG] !== 0x04)
          throw Error('Invalid X.509 extension OCTET STRING tag: ' + val_node[DER_TAG])
        const oid = derOidStr(der.subarray(parts[0][DER_START], parts[0][DER_END]))
        if (seen_oid.has(oid)) throw Error('Duplicate X.509 extension: ' + oid)
        seen_oid.add(oid)
        ext_li.push([oid, der.subarray(val_node[DER_START], val_node[DER_END])])
      }
    }
    const sig_alg_raw = der.subarray(sig_alg_node[DER_START], sig_alg_node[DER_END]),
      tbs_sig_raw = der.subarray(tbs_sig_node[DER_START], tbs_sig_node[DER_END]),
      sig_alg_parts = derChildLi(der, sig_alg_node[DER_START], sig_alg_node[DER_END])
    if (!sig_alg_parts.length || sig_alg_parts[0][DER_TAG] !== 0x06)
      throw Error('Invalid X.509 signatureAlgorithm')
    const sig_oid = derOidStr(der.subarray(sig_alg_parts[0][DER_START], sig_alg_parts[0][DER_END])),
      sig_bytes = der.subarray(sig_bit_start + 1, sig_bit_end),
      tbs_raw = der.subarray(cert[DER_START], tbs_node[DER_END]),
      spki_raw = der.subarray(subject_node[DER_END], spki_node[DER_END])
    return [
      version,
      parseTimeNode(der, not_before),
      parseTimeNode(der, not_after),
      issuer_raw,
      subject_raw,
      spki_raw,
      tbs_raw,
      sig_oid,
      sig_bytes,
      ext_li,
      bytesEq(sig_alg_raw, tbs_sig_raw)
    ]
  },
  sanFromExtLi = (ext_li) => {
    const san_ext = ext_li.find(([oid]) => oid === OID_SAN)
    if (!san_ext) return []
    const raw = san_ext[1],
      seq = derRead(raw, 0)
    if (seq[DER_TAG] !== 0x30 || seq[DER_NEXT] !== raw.length)
      throw Error('Invalid X.509 SAN extension')
    const out_li = []
    for (const item of derChildLi(raw, seq[DER_START], seq[DER_END])) {
      if (item[DER_TAG] === 0x82)
        out_li.push(textDecode(raw.subarray(item[DER_START], item[DER_END])))
      else if (item[DER_TAG] === 0x87)
        out_li.push(formatIp(raw.subarray(item[DER_START], item[DER_END])))
    }
    return out_li
  },
  basicCaCheck = (ext_li, version) => {
    const bc_ext = ext_li.find(([oid]) => oid === OID_BASIC_CONSTRAINTS)
    if (!bc_ext) return version < 2
    try {
      const raw = bc_ext[1],
        seq = derRead(raw, 0)
      if (seq[DER_TAG] !== 0x30 || seq[DER_NEXT] !== raw.length) return false
      const child_li = derChildLi(raw, seq[DER_START], seq[DER_END])
      if (!child_li.length || child_li[0][DER_TAG] !== 0x01) return false
      if (child_li[0][DER_END] - child_li[0][DER_START] !== 1) return false
      return raw[child_li[0][DER_START]] !== 0
    } catch {
      return false
    }
  },
  keyUsageCaCheck = (ext_li) => {
    const ku_ext = ext_li.find(([oid]) => oid === OID_KEY_USAGE)
    if (!ku_ext) return true
    try {
      const raw = ku_ext[1],
        bit_str = derRead(raw, 0)
      if (bit_str[DER_TAG] !== 0x03 || bit_str[DER_NEXT] !== raw.length) return false
      const start = bit_str[DER_START],
        end = bit_str[DER_END],
        data_len = end - start - 1
      if (data_len < 1) return false
      const unused = raw[start]
      if (unused > 7 || (data_len === 1 && unused > 2)) return false
      return (raw[start + 1] & 0x04) !== 0
    } catch {
      return false
    }
  },
  ecdsaDerToRaw = (sig_der, part_len) => {
    const seq = derRead(sig_der, 0),
      [r_node, s_node] = derChildLi(sig_der, seq[DER_START], seq[DER_END]),
      out = new Uint8Array(part_len * 2),
      writeInt = (node, dst_off) => {
        let src = sig_der.subarray(node[DER_START], node[DER_END])
        while (src.length > part_len && src[0] === 0) src = src.subarray(1)
        if (src.length > part_len) throw Error('Invalid ECDSA signature length')
        out.set(src, dst_off + (part_len - src.length))
      }
    writeInt(r_node, 0)
    writeInt(s_node, part_len)
    return out
  },
  spkiCurveInfo = (spki_raw) => {
    const root = derRead(spki_raw, 0),
      alg_node = derChildLi(spki_raw, root[DER_START], root[DER_END])[0],
      alg_parts = derChildLi(spki_raw, alg_node[DER_START], alg_node[DER_END])
    if (alg_parts.length < 2 || alg_parts[1][DER_TAG] !== 0x06) return null
    const curve_oid = derOidStr(spki_raw.subarray(alg_parts[1][DER_START], alg_parts[1][DER_END]))
    return CURVE_MAP.get(curve_oid) ?? null
  },
  certSigVerify = async (tbs_raw, sig_oid, sig_bytes, issuer_spki) => {
    const rsa_hash = RSA_HASH_MAP.get(sig_oid)
    if (rsa_hash) {
      const pub = await crypto.subtle.importKey(
        'spki',
        issuer_spki,
        { name: 'RSASSA-PKCS1-v1_5', hash: rsa_hash },
        false,
        ['verify']
      )
      return crypto.subtle.verify('RSASSA-PKCS1-v1_5', pub, sig_bytes, tbs_raw)
    }
    const ec_hash = ECDSA_HASH_MAP.get(sig_oid)
    if (ec_hash) {
      const curve_info = spkiCurveInfo(issuer_spki)
      if (!curve_info) return false
      const [namedCurve, part_len] = curve_info,
        pub = await crypto.subtle.importKey(
          'spki',
          issuer_spki,
          { name: 'ECDSA', namedCurve },
          false,
          ['verify']
        ),
        raw_sig = ecdsaDerToRaw(sig_bytes, part_len)
      return crypto.subtle.verify({ name: 'ECDSA', hash: ec_hash }, pub, raw_sig, tbs_raw)
    }
    return false
  }

export const CERT_START_MS = 0,
  CERT_END_MS = 1,
  CHAIN_OK = 0,
  CHAIN_ERR_EMPTY = 1,
  CHAIN_ERR_EXPIRED = 2,
  CHAIN_ERR_NOT_YET_VALID = 3,
  CHAIN_ERR_DOMAIN = 4,
  CHAIN_ERR_LINK = 5,
  CHAIN_ERR_CA_BASIC = 6,
  CHAIN_ERR_SIG = 7,
  certValidity = (pem_chain) => {
    const parsed = certTbsParse(pemToDer(pemFirst(pem_chain)))
    return [parsed[1], parsed[2]]
  },
  certFingerprint = async (pem_chain) => {
    const der = pemToDer(pemFirst(pem_chain))
    return hex(await sha256Bytes(der))
  },
  certSanLi = (pem_chain) => {
    const parsed = certTbsParse(pemToDer(pemFirst(pem_chain)))
    return sanFromExtLi(parsed[9])
  },
  // Caller trust-anchor responsibility: certChainVerify checks certificate DER structure,
  // validity window, SAN match, CA BasicConstraints/KeyUsage, and signatures within pem_chain;
  // callers MUST independently verify that the terminal anchor belongs to a trusted root store.
  certChainVerify = async (pem_chain, now_ms = Date.now(), target_domain = '') => {
    const pem_li = pemLi(pem_chain)
    if (!pem_li.length) return [CHAIN_ERR_EMPTY, 0]
    const parsed_li = []
    for (let i = 0; i < pem_li.length; ++i) {
      const parsed = certTbsParse(pemToDer(pem_li[i]))
      parsed_li.push(parsed)
      if (!parsed[10]) return [CHAIN_ERR_SIG, i]
      if (now_ms < parsed[1]) return [CHAIN_ERR_NOT_YET_VALID, i]
      if (now_ms > parsed[2]) return [CHAIN_ERR_EXPIRED, i]
      if (i === 0 && target_domain) {
        const san_li = sanFromExtLi(parsed[9])
        if (!san_li.some((san) => domainSanMatch(san, target_domain))) return [CHAIN_ERR_DOMAIN, 0]
      }
      if (i > 0 && (!basicCaCheck(parsed[9], parsed[0]) || !keyUsageCaCheck(parsed[9])))
        return [CHAIN_ERR_CA_BASIC, i]
    }
    for (let i = 0; i < parsed_li.length - 1; ++i) {
      const child = parsed_li[i],
        issuer = parsed_li[i + 1]
      if (!bytesEq(child[3], issuer[4])) return [CHAIN_ERR_LINK, i]
      try {
        const ok = await certSigVerify(child[6], child[7], child[8], issuer[5])
        if (ok !== true) return [CHAIN_ERR_SIG, i]
      } catch {
        return [CHAIN_ERR_SIG, i]
      }
    }
    if (parsed_li.length === 1 && bytesEq(parsed_li[0][3], parsed_li[0][4])) {
      const self = parsed_li[0]
      try {
        const ok = await certSigVerify(self[6], self[7], self[8], self[5])
        if (ok !== true) return [CHAIN_ERR_SIG, 0]
      } catch {
        return [CHAIN_ERR_SIG, 0]
      }
    }
    return [CHAIN_OK, parsed_li.length]
  }
