// Exponential backoff and configurable retry runner using array options.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  optParse = (opt_li) => {
    const out = [3, 0, null, sleep, 30000, 2, 0]
    for (let i = 0; i < opt_li.length; ++i) {
      const [key, val] = opt_li[i],
        idx = key - 1
      if (idx < 0 || idx >= out.length) throw Error('Unknown retry option key: ' + key)
      out[idx] = val
    }
    return out
  }

export const RETRY_VAL = 0,
  RETRY_COUNT = 1,
  RETRY_MAX = 1,
  RETRY_DELAY_MS = 2,
  RETRY_OK = 3,
  RETRY_WAIT = 4,
  RETRY_MAX_DELAY_MS = 5,
  RETRY_FACTOR = 6,
  RETRY_JITTER = 7,
  backoffMs = (
    attempt,
    base_ms = 200,
    max_ms = 30000,
    factor = 2,
    jitter = 0,
    rand_fn = Math.random
  ) => {
    if (base_ms <= 0) return 0
    const raw = Math.min(max_ms, base_ms * factor ** attempt)
    if (jitter <= 0) return Math.round(raw)
    const spread = raw * jitter
    return Math.max(0, Math.round(raw + (rand_fn() * 2 - 1) * spread))
  },
  retryRun = async (fn, opt_li = []) => {
    const [max_retry, delay, okCheck, waitFn, max_delay_ms, factor, jitter] = optParse(opt_li)
    for (let attempt = 0; attempt <= max_retry; ++attempt) {
      let ok = false,
        val
      try {
        val = await fn(attempt)
        ok = true
      } catch (err) {
        if (attempt === max_retry) throw err
      }
      if (ok && (!okCheck || okCheck(val) || attempt === max_retry)) return [val, attempt]
      const ms =
        typeof delay === 'function'
          ? delay(attempt, val)
          : backoffMs(attempt, delay, max_delay_ms, factor, jitter)
      if (ms > 0) await waitFn(ms)
    }
  },
  retryWrap =
    (fn, opt_li = []) =>
    (...arg_li) =>
      retryRun(() => fn(...arg_li), opt_li)
