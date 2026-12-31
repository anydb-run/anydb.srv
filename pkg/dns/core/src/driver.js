// Unified array-tuple DNS driver contract, 429/5xx exponential-backoff fetch wrapper, and dispatchers.
import {
  backoffMs,
  RETRY_DELAY_MS,
  RETRY_MAX,
  RETRY_MAX_DELAY_MS,
  RETRY_OK,
  RETRY_WAIT,
  retryRun
} from '@anydb.run/cloud-sign/retry'
import { txtOwnedDiff } from './txt.js'

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  IDEMPOTENT_METHOD_SET = new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']),
  headerGet = (headers, name) => {
    if (!headers) return ''
    const lower = name.toLowerCase()
    if (typeof headers.get === 'function') return headers.get(name) ?? headers.get(lower) ?? ''
    if (Array.isArray(headers)) {
      const hit = headers.find(([k]) => String(k).toLowerCase() === lower)
      return hit ? String(hit[1] ?? '') : ''
    }
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) return String(v ?? '')
    }
    return ''
  },
  retryAfterMs = (response, max_ms) => {
    const raw = String(headerGet(response?.headers, 'retry-after')).trim()
    if (!raw) return 0
    if (/^\d+(?:\.\d+)?$/.test(raw)) {
      const sec = Number(raw)
      return Number.isFinite(sec) && sec > 0 ? Math.min(max_ms, Math.round(sec * 1000)) : 0
    }
    const at = Date.parse(raw)
    if (!Number.isFinite(at)) return 0
    const delta = at - Date.now()
    return delta > 0 ? Math.min(max_ms, Math.round(delta)) : 0
  }

export const DRV_READ_TXT = 0,
  DRV_SYNC_TXT = 1,
  DRV_LIST_REC = 2,
  DRV_UPSERT_REC = 3,
  DRV_DELETE_REC = 4,
  DRV_CHALLENGE_OPEN = 5,
  DNS_OPT_BASE = 1,
  DNS_OPT_FETCH = 2,
  DNS_OPT_RETRY_MAX = 3,
  DNS_OPT_RETRY_BASE_MS = 4,
  DNS_OPT_RETRY_MAX_MS = 5,
  DNS_OPT_WAIT = 6,
  DNS_OPT_SIGNAL = 7,
  DNS_OPT_ZONE_ID = 8,
  dnsOptParse = (opt_li, default_base) => {
    const out = [default_base, fetch, 2, 200, 5000, defaultSleep, null, '']
    for (let i = 0; i < opt_li.length; ++i) {
      const [key, val] = opt_li[i],
        idx = key - 1
      if (idx < 0 || idx >= out.length) throw Error('Unknown DNS option key: ' + key)
      out[idx] = val
    }
    return out
  },
  isRetryStatus = (status) => status === 429 || (status >= 500 && status < 600),
  // Retries idempotent network failures and HTTP 429/5xx with bounded Retry-After and backoff.
  dnsRetryFetch = async (runOnce, opt_li = [], method = 'GET') => {
    const [, , retry_max, retry_base_ms, retry_max_ms, wait_fn, signal] = dnsOptParse(opt_li, ''),
      can_retry = IDEMPOTENT_METHOD_SET.has(String(method || 'GET').toUpperCase()),
      eff_retry_max = can_retry ? retry_max : 0,
      [[res, err]] = await retryRun(
        async (attempt) => {
          if (signal?.aborted) return [null, signal.reason ?? Error('Aborted'), false, 0]
          try {
            const response = await runOnce()
            if (can_retry && attempt < eff_retry_max && isRetryStatus(response.status)) {
              const hint_ms = retryAfterMs(response, retry_max_ms)
              await Promise.resolve(response.body?.cancel?.()).catch(() => {})
              return [response, null, true, hint_ms]
            }
            return [response, null, false, 0]
          } catch (caught) {
            return [null, caught, can_retry && attempt < eff_retry_max && !signal?.aborted, 0]
          }
        },
        [
          [RETRY_MAX, eff_retry_max],
          [
            RETRY_DELAY_MS,
            (attempt, val) => {
              const exp_ms = backoffMs(attempt, retry_base_ms, retry_max_ms, 2, 0),
                hint_ms = val?.[3] ?? 0
              return Math.min(retry_max_ms, Math.max(exp_ms, hint_ms))
            }
          ],
          [RETRY_MAX_DELAY_MS, retry_max_ms],
          [RETRY_WAIT, wait_fn],
          [RETRY_OK, ([, , retryable]) => !retryable]
        ]
      )
    if (err) throw err
    return res
  },
  readTxt = (driver, domain, rr, signal) => driver[DRV_READ_TXT](domain, rr, signal),
  syncTxt = (driver, domain, rr, add_li = [], drop_li = [], signal) =>
    driver[DRV_SYNC_TXT](domain, rr, add_li, drop_li, signal),
  syncOwnedTxt = async (driver, domain, rr, desired_li, owner_tag = '', signal) => {
    const existing_li = await readTxt(driver, domain, rr, signal),
      [add_li, drop_li, next_li] = txtOwnedDiff(existing_li, desired_li, owner_tag)
    if (!add_li.length && !drop_li.length) return [false, next_li]
    const changed = await syncTxt(driver, domain, rr, add_li, drop_li, signal)
    return [Boolean(changed), next_li]
  },
  listRecords = (driver, domain, filter_li = [], signal) =>
    driver[DRV_LIST_REC](domain, filter_li, signal),
  upsertRecord = (driver, domain, rec, signal) => driver[DRV_UPSERT_REC](domain, rec, signal),
  deleteRecord = (driver, domain, rec_id, signal) => driver[DRV_DELETE_REC](domain, rec_id, signal),
  challengeOpen = (driver) =>
    driver[DRV_CHALLENGE_OPEN] ??
    (async (domain, rr, signal) => {
      const existing = await readTxt(driver, domain, rr, signal)
      return [
        existing,
        (add_li = [], drop_li = []) => syncTxt(driver, domain, rr, add_li, drop_li, signal)
      ]
    })
