import { socketBind, tcpOpen } from './conn.js'

export default async (host, port, timeout_ms = 0) =>
  socketBind(await tcpOpen(host, port, timeout_ms))
