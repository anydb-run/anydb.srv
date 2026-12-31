// Shared Node and Bun TCP base connection, TLS wrapper, and stream tuple binder.

import { connect as netConnect, isIP } from 'node:net'
import { connect as tlsConnect } from 'node:tls'

import { ERR_CONNECT, ERR_SOCKET, ERR_TIMEOUT, connectErr } from '../err.js'

const EMPTY_U8 = new Uint8Array(0),
  waitEvent = (emitter, ok_event, err_event, timeout_ms = 0) =>
    new Promise((resolve, reject) => {
      let settled = false,
        timer
      const cleanup = () => {
          if (timer !== undefined) clearTimeout(timer)
          emitter.off(ok_event, on_ok)
          emitter.off(err_event, on_err)
        },
        on_ok = () => {
          if (settled) return
          settled = true
          cleanup()
          resolve()
        },
        on_err = (err) => {
          if (settled) return
          settled = true
          cleanup()
          reject(connectErr(ERR_CONNECT, 'socket connect failed: ' + err.message))
        }
      emitter.once(ok_event, on_ok)
      emitter.once(err_event, on_err)
      if (timeout_ms > 0) {
        timer = setTimeout(() => {
          if (settled) return
          settled = true
          cleanup()
          emitter.destroy?.()
          reject(connectErr(ERR_TIMEOUT, 'socket connect timeout after ' + timeout_ms + 'ms'))
        }, timeout_ms)
      }
    })

export const tcpOpen = async (host, port, timeout_ms = 0) => {
    const sock = netConnect({ host, port })
    await waitEvent(sock, 'connect', 'error', timeout_ms)
    return sock
  },
  tlsWrap = async (plain_sock, host, timeout_ms = 0, tls_opt = []) => {
    const [server_name, ca, insecure] = tls_opt,
      name = server_name || host,
      opt = {
        socket: plain_sock,
        rejectUnauthorized: !insecure
      }
    if (isIP(name)) opt.host = name
    else opt.servername = name
    if (ca !== undefined) opt.ca = ca
    const sock = tlsConnect(opt)
    await waitEvent(sock, 'secureConnect', 'error', timeout_ms)
    return sock
  },
  socketBind = (initial_sock, upgrade_fn = null) => {
    let data_li = [],
      data_idx = 0,
      waiter_li = [],
      waiter_idx = 0,
      current = null,
      closed = false,
      ended = false,
      read_err = null
    const waiterPop = () => {
        const item = waiter_li[waiter_idx++]
        if (waiter_idx >= waiter_li.length) {
          waiter_li = []
          waiter_idx = 0
        }
        return item
      },
      on_data = (chunk) => {
        const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice()
        if (waiter_idx < waiter_li.length) {
          const [resolve] = waiterPop()
          resolve(bytes)
        } else {
          data_li.push(bytes)
        }
      },
      finishAll = () => {
        ended = true
        while (waiter_idx < waiter_li.length) {
          const [resolve] = waiterPop()
          resolve(EMPTY_U8)
        }
      },
      on_end = () => {
        if (data_idx >= data_li.length) finishAll()
        else data_li.push(null)
      },
      on_close = () => {
        if (data_idx >= data_li.length) finishAll()
        else data_li.push(null)
      },
      on_error = (err) => {
        read_err = connectErr(ERR_SOCKET, 'socket error: ' + err.message)
        while (waiter_idx < waiter_li.length) {
          const [, reject] = waiterPop()
          reject(read_err)
        }
      },
      bind = (sock) => {
        current = sock
        sock.on('data', on_data)
        sock.on('end', on_end)
        sock.on('close', on_close)
        sock.on('error', on_error)
      },
      unbind = (sock) => {
        sock.off('data', on_data)
        sock.off('end', on_end)
        sock.off('close', on_close)
        sock.off('error', on_error)
      },
      read = () => {
        if (data_idx < data_li.length) {
          const item = data_li[data_idx++]
          if (data_idx >= data_li.length) {
            data_li = []
            data_idx = 0
          }
          return Promise.resolve(item === null ? EMPTY_U8 : item)
        }
        if (read_err) return Promise.reject(read_err)
        if (ended) return Promise.resolve(EMPTY_U8)
        return new Promise((resolve, reject) => {
          waiter_li.push([resolve, reject])
        })
      },
      write = (bytes) => {
        if (!current || current.destroyed)
          return Promise.reject(connectErr(ERR_SOCKET, 'socket is closed'))
        return new Promise((resolve, reject) => {
          current.write(bytes, (err) => {
            if (err) reject(connectErr(ERR_SOCKET, 'socket write failed: ' + err.message))
            else resolve()
          })
        })
      },
      end = () => {
        if (!current || current.destroyed) return Promise.resolve()
        return new Promise((resolve) => {
          current.end(() => resolve())
        })
      },
      close = () => {
        if (closed) return Promise.resolve()
        closed = true
        if (current && !current.destroyed) current.destroy()
        finishAll()
        return Promise.resolve()
      }
    bind(initial_sock)
    if (!upgrade_fn) {
      const sock = [read, write, end, close]
      Object.defineProperty(sock, Symbol.asyncDispose, { value: close })
      return sock
    }
    const startTls = async (tls_server_name) => {
        const plain = current
        unbind(plain)
        const secure = await upgrade_fn(plain, tls_server_name)
        bind(secure)
      },
      sock = [read, write, end, close, startTls]
    Object.defineProperty(sock, Symbol.asyncDispose, { value: close })
    return sock
  }
