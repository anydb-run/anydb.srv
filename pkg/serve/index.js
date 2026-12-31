// Zero-third-party Node http/https server wrapping a Web Standard Fetch handler.
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import ERR from '@3-/log/ERR.js'
import reqFromNode from './req.js'
import resToNode from './res.js'

const listenerCreate = (fetchFn, is_https, default_host) => async (req, res) => {
  let cleanup = null
  try {
    const [web_req, reqCleanup] = reqFromNode(req, res, is_https, default_host)
    cleanup = reqCleanup
    const web_res = await fetchFn(web_req)
    await resToNode(web_res, req, res)
  } catch (err) {
    ERR('serve handler error:', err)
    if (!res.headersSent && !res.destroyed) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Internal Server Error')
    } else if (!res.destroyed) {
      res.destroy(err)
    }
  } finally {
    cleanup?.()
  }
}

export const SERVE_PORT = 0,
  SERVE_HOST = 1,
  SERVE_CERT = 2,
  SERVE_KEY = 3,
  SERVER_URL = 0,
  SERVER_PORT = 1,
  SERVER_STOP = 2

const SERVE_DEF = [0, '127.0.0.1', null, null]

export default async (fetchFn, opt_li = []) => {
  let cfg = SERVE_DEF
  if (opt_li?.length) {
    cfg = SERVE_DEF.slice()
    for (const [k, v] of opt_li) cfg[k] = v
  }
  const [raw_port, host, cert, key] = cfg,
    port = Number(raw_port),
    is_https = Boolean(cert && key),
    url_host = host.includes(':') ? '[' + host + ']' : host,
    listener = listenerCreate(fetchFn, is_https, url_host),
    server = is_https ? createHttpsServer({ cert, key }, listener) : createHttpServer(listener)
  await new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(port, host, () => {
      server.off('error', fail)
      done()
    })
  })
  const addr = server.address(),
    bound_port = typeof addr === 'object' && addr ? addr.port : port,
    proto = is_https ? 'https://' : 'http://',
    url = new URL(proto + url_host + ':' + bound_port + '/'),
    stop = () =>
      new Promise((done) => {
        server.closeAllConnections?.()
        server.close(() => done())
      }),
    out = [url, bound_port, stop]
  Object.defineProperty(out, Symbol.asyncDispose, { value: stop })
  return out
}
