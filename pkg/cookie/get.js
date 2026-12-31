// Zero-regex lazy Cookie header iterator and single-value lookup.

const isWs = (code) => code === 32 || code === 9,
  trimSlice = (raw, start, end) => {
    let s = start,
      e = end
    while (s < e && isWs(raw.charCodeAt(s))) ++s
    while (e > s && isWs(raw.charCodeAt(e - 1))) --e
    return raw.slice(s, e)
  },
  rawOf = (src) => {
    if (typeof src === 'string') return src
    if (src?.headers) return src.headers.get('cookie') ?? ''
    if (typeof src?.get === 'function') return src.get('cookie') ?? ''
    return ''
  }

export function* cookieIter(src) {
  const raw = rawOf(src),
    len = raw.length
  let pos = 0
  while (pos < len) {
    const semi = raw.indexOf(';', pos),
      end = semi === -1 ? len : semi,
      eq = raw.indexOf('=', pos)
    if (eq !== -1 && eq < end) {
      const name = trimSlice(raw, pos, eq)
      if (name) yield [name, trimSlice(raw, eq + 1, end)]
    }
    if (semi === -1) break
    pos = semi + 1
  }
}

export default (src, name) => cookieIter(src).find(([k]) => k === name)?.[1] ?? ''
