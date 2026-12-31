// Stream a Web Standard Response to a Node ServerResponse preserving Set-Cookie and backpressure.
const NO_BODY_STATUS = new Set([204, 205, 304]),
  headerMapFrom = (headers) => {
    const out = {}
    for (const [key, val] of headers) {
      if (key === 'set-cookie') continue
      out[key] = val
    }
    const cookie_li = headers.getSetCookie?.() ?? []
    if (cookie_li.length) out['set-cookie'] = cookie_li
    return out
  },
  waitDrain = (res) =>
    new Promise((done) => {
      const finish = () => {
        res.off('drain', finish)
        res.off('close', finish)
        res.off('error', finish)
        done()
      }
      res.once('drain', finish)
      res.once('close', finish)
      res.once('error', finish)
    }),
  resToNode = async (response, req, res) => {
    const status = response.status,
      header_map = headerMapFrom(response.headers)
    res.writeHead(status, header_map)
    if (req.method === 'HEAD' || !response.body || NO_BODY_STATUS.has(status)) {
      res.end()
      return
    }
    const reader = response.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (res.destroyed || res.writableEnded) {
          await reader.cancel()
          return
        }
        if (!res.write(value)) await waitDrain(res)
      }
      if (!res.destroyed && !res.writableEnded) res.end()
    } catch (err) {
      await reader.cancel().catch(() => {})
      if (!res.destroyed) res.destroy(err)
    }
  }

export default resToNode
