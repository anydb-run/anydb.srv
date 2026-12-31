// Stream reader/writer tuple binder for cloudflare:sockets instances.

import { ERR_SOCKET, connectErr } from '../err.js'

export const connBind = (socket) => {
  let reader = socket.readable.getReader(),
    writer = socket.writable.getWriter()
  const read = async () => {
      const { value, done } = await reader.read()
      return done ? new Uint8Array(0) : value
    },
    write = async (bytes) => {
      try {
        await writer.write(bytes)
      } catch (err) {
        throw connectErr(ERR_SOCKET, 'socket write failed: ' + err)
      }
    },
    end = async () => {
      await writer.close()
    },
    close = async () => {
      try {
        await reader.cancel()
      } catch {}
      try {
        await writer.abort()
      } catch {}
    },
    release = () => {
      // workerd requires releasing reader/writer locks before calling startTls().
      try {
        reader.releaseLock()
      } catch {}
      try {
        writer.releaseLock()
      } catch {}
    },
    rebind = (next_sock) => {
      reader = next_sock.readable.getReader()
      writer = next_sock.writable.getWriter()
    },
    sock = [read, write, end, close]
  Object.defineProperty(sock, Symbol.asyncDispose, { value: close })
  return [sock, rebind, release]
}

export default (socket) => connBind(socket)[0]
