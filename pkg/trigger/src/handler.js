// Unified ack/retry/reject trigger outcome contract and error-boundary wrapper.
import { routeDispatch } from './envelope.js'

export const STATUS_ACK = 'ack',
  STATUS_RETRY = 'retry',
  STATUS_REJECT = 'reject',
  ack = () => ({ status: STATUS_ACK }),
  retry = (code = 'WORKER_ERR', msg = '') => ({
    status: STATUS_RETRY,
    code: String(code || 'WORKER_ERR'),
    msg: String(msg ?? '')
  }),
  reject = (code = 'WORKER_REJECT', msg = '') => ({
    status: STATUS_REJECT,
    code: String(code || 'WORKER_REJECT'),
    msg: String(msg ?? '')
  }),
  triggerWrap =
    (handler, default_code = 'WORKER_ERR') =>
    async (ev, env) => {
      try {
        const res = await handler(ev, env)
        if (
          res &&
          typeof res === 'object' &&
          (res.status === STATUS_ACK || res.status === STATUS_RETRY || res.status === STATUS_REJECT)
        )
          return res
        return ack()
      } catch (err) {
        if (err?.reject === true) return reject(err.code || 'WORKER_REJECT', err?.message ?? err)
        return retry(err?.code || default_code, err?.message ?? err)
      }
    },
  triggerApp = (route_li, fallback_fn = null, default_code = 'WORKER_ERR') => ({
    trigger: triggerWrap(routeDispatch(route_li, fallback_fn), default_code)
  })
