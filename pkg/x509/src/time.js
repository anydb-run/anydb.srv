// Certificate validity timestamp parsing and renewal window calculations.
const DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})[ T]([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/

export const MIN_PER_DAY = 1440,
  nowMin = (now_ms = Date.now()) => Math.floor(now_ms / 60000),
  renewAt = (start, expiry) => {
    const lead = Math.ceil((expiry - start) / 10)
    return expiry - Math.min(10 * MIN_PER_DAY, Math.max(MIN_PER_DAY, lead))
  },
  certNeedsRenew = (start_ms, end_ms, now_ms = Date.now()) =>
    nowMin(now_ms) >= renewAt(nowMin(start_ms), nowMin(end_ms)),
  expires = (value, offset = '+00:00') => {
    if (typeof value !== 'string' || !value) return null
    const match = DATE_RE.exec(value)
    if (!match) return null
    const [, year, month, day] = match
    if (
      +month < 1 ||
      +month > 12 ||
      +day < 1 ||
      +day > new Date(Date.UTC(+year, +month, 0)).getUTCDate()
    )
      return null
    const iso = value.replace(' ', 'T'),
      time = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(iso) ? iso : iso + offset)
    return Number.isFinite(time) ? time : null
  }
