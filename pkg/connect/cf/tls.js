import tcp from './tcp.js'

export default (host, port, timeout_ms = 0, opt = {}) =>
  tcp(host, port, timeout_ms, { ...opt, secureTransport: 'on' })
