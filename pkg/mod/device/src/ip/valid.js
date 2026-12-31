// Strict IPv4/IPv6 validator and lazy ES2025 iterator header IP extractor.

const IPV4_PART_RE = /^(?:0|[1-9]\d{0,2})$/,
  HEX_GROUP_RE = /^[0-9a-fA-F]{1,4}$/,
  ipv4Valid = (raw) => {
    const part_li = raw.split('.')
    if (part_li.length !== 4) return false
    for (let i = 0; i < 4; ++i) {
      const seg = part_li[i]
      if (!IPV4_PART_RE.test(seg) || Number(seg) > 255) return false
    }
    return true
  },
  ipv6GroupCount = (side) => {
    if (!side) return 0
    const part_li = side.split(':')
    let count = 0
    for (let i = 0; i < part_li.length; ++i) {
      const seg = part_li[i]
      if (i === part_li.length - 1 && seg.includes('.')) {
        if (!ipv4Valid(seg)) return -1
        count += 2
        continue
      }
      if (!HEX_GROUP_RE.test(seg)) return -1
      ++count
    }
    return count
  },
  ipv6Valid = (raw) => {
    const gap = raw.indexOf('::')
    if (gap === -1) return ipv6GroupCount(raw) === 8
    if (raw.indexOf('::', gap + 2) !== -1) return false
    const left = ipv6GroupCount(raw.slice(0, gap)),
      right = ipv6GroupCount(raw.slice(gap + 2))
    return left >= 0 && right >= 0 && left + right < 8
  }

export const ipValid = (raw) =>
    typeof raw === 'string' &&
    raw.length >= 3 &&
    raw.length <= 45 &&
    (raw.includes(':') ? ipv6Valid(raw) : ipv4Valid(raw)),
  ipFirst = (raw) => {
    const i = raw.indexOf(',')
    return (i === -1 ? raw : raw.slice(0, i)).trim()
  },
  ipFromHeaders = (headers, key_li) =>
    key_li
      .values()
      .map((key) => headers.get(key))
      .filter(Boolean)
      .map(ipFirst)
      .find(ipValid) ?? null
