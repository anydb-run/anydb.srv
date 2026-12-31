// Minimal JSON-array RPC helper with automatic 428 captcha modal replay.
const rpcSend = (path, arg_li, origin) =>
  fetch((origin ?? '') + path, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(arg_li)
  })

export default async (path, arg_li = [], captcha_open, origin) => {
  let res = await rpcSend(path, arg_li, origin)
  if (res.status === 428 && captcha_open) {
    const passed = await captcha_open()
    if (!passed) return null
    res = await rpcSend(path, arg_li, origin)
  }
  if (!res.ok) {
    const err = Error('RPC failed: ' + path + ' HTTP ' + res.status)
    err.status = res.status
    throw err
  }
  return res.json()
}
