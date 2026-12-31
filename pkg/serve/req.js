// Convert a Node IncomingMessage into a Web Standard Request with abort propagation.
import { Readable } from 'node:stream'

const headersFromRaw = (raw_li) => {
    const headers = new Headers()
    for (let i = 0; i < raw_li.length; i += 2) {
      const name = raw_li[i]
      if (!name || name.charCodeAt(0) === 58) continue
      headers.append(name, raw_li[i + 1] ?? '')
    }
    return headers
  },
  reqFromNode = (req, res, is_https, default_host) => {
    const scheme = is_https ? 'https://' : 'http://',
      host = req.headers.host || default_host,
      target = req.url || '/',
      url = scheme + host + target,
      method = req.method || 'GET',
      controller = new AbortController(),
      onClose = () => {
        if (!res.writableFinished) controller.abort()
      }
    res.once('close', onClose)
    const init = {
      method,
      headers: headersFromRaw(req.rawHeaders),
      signal: controller.signal
    }
    if (method !== 'GET' && method !== 'HEAD') {
      init.body = Readable.toWeb(req)
      init.duplex = 'half'
    }
    return [new Request(url, init), () => res.off('close', onClose)]
  }

export default reqFromNode
