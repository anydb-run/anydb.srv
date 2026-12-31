// Base TCP socket opener for cloudflare:sockets accepting raw connect options.

import { connect as cfConnect } from 'cloudflare:sockets'

import { ERR_CONNECT, ERR_TIMEOUT, connectErr } from '../err.js'
import conn from './conn.js'

export const tcpRaw = async (host, port, timeout_ms = 0, opt = {}) => {
  const socket = cfConnect({ hostname: host, port }, opt)
  let timer
  try {
    if (timeout_ms > 0) {
      await Promise.race([
        socket.opened,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(connectErr(ERR_TIMEOUT, 'socket connect timeout after ' + timeout_ms + 'ms'))
          }, timeout_ms)
        })
      ])
    } else {
      await socket.opened
    }
  } catch (err) {
    try {
      await socket.close()
    } catch {}
    if (err?.code === ERR_TIMEOUT) throw err
    throw connectErr(ERR_CONNECT, 'socket connect failed: ' + err)
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  return socket
}

export default async (host, port, timeout_ms = 0, opt = {}) =>
  conn(await tcpRaw(host, port, timeout_ms, opt))
