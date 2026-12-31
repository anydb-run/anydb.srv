import { connBind } from './conn.js'
import { tcpRaw } from './tcp.js'

export default async (host, port, timeout_ms = 0, opt = {}) => {
  let last = await tcpRaw(host, port, timeout_ms, { ...opt, secureTransport: 'starttls' })
  const [io_li, rebind, release] = connBind(last),
    startTls = async () => {
      release()
      last = await last.startTls()
      rebind(last)
    }
  return [...io_li, startTls]
}
