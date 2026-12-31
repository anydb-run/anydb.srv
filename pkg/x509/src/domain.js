// Domain normalization, wildcard/single-label matching, and DNS TXT chunking.
const TRAIL_DOT_RE = /\.+$/,
  TXT_MAX_LEN = 255,
  TXT_QUOTED_RE = /^"[^"]*"(?:\s+"[^"]*")*$/,
  TXT_SEG_RE = /"[^"]*"/g,
  txtChunkLi = (text) => {
    const seg_li = []
    for (let i = 0; i < text.length; i += TXT_MAX_LEN)
      seg_li.push('"' + text.slice(i, i + TXT_MAX_LEN) + '"')
    return seg_li.length > 0 ? seg_li : ['""']
  }

export const domainClean = (domain) =>
    String(domain ?? '')
      .trim()
      .replace(TRAIL_DOT_RE, '')
      .toLowerCase(),
  domainMatch = (cert_domain, target_domain) => {
    const base = domainClean(cert_domain),
      target = domainClean(target_domain)
    if (!base || !target) return false
    if (target === base) return true
    if (!target.endsWith('.' + base)) return false
    return !target.slice(0, -base.length - 1).includes('.')
  },
  domainSanMatch = (san, target_domain) => {
    const pattern = domainClean(san),
      target = domainClean(target_domain)
    if (!pattern || !target) return false
    if (pattern.startsWith('*.')) {
      const base = pattern.slice(2)
      if (!base || !target.endsWith('.' + base)) return false
      return !target.slice(0, -base.length - 1).includes('.')
    }
    return pattern === target
  },
  txtFormat = (raw) => {
    const trimmed = String(raw).trim()
    if (TXT_QUOTED_RE.test(trimmed)) {
      const seg_li = trimmed.match(TXT_SEG_RE) ?? []
      if (seg_li.length > 0 && seg_li.every((seg) => seg.length - 2 <= TXT_MAX_LEN)) return trimmed
      if (seg_li.length === 1) return txtChunkLi(trimmed.slice(1, -1)).join(' ')
    }
    return txtChunkLi(trimmed).join(' ')
  }
