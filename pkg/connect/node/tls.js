import { socketBind, tcpOpen, tlsWrap } from './conn.js'

export default async (host, port, timeout_ms = 0, tls_opt = []) => {
  const raw = await tcpOpen(host, port, timeout_ms)
  try {
    return socketBind(await tlsWrap(raw, host, timeout_ms, tls_opt))
  } catch (err) {
    raw.destroy()
    throw err
  }
}
