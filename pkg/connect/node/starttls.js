import { socketBind, tcpOpen, tlsWrap } from './conn.js'

export default async (host, port, timeout_ms = 0, tls_opt = []) => {
  const raw = await tcpOpen(host, port, timeout_ms)
  return socketBind(raw, (plain, name_override) =>
    tlsWrap(plain, host, timeout_ms, [name_override || tls_opt[0] || host, tls_opt[1], tls_opt[2]])
  )
}
