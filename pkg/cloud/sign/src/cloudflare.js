// Cloudflare API Token and Global Key header builder and v4 request helper.
export const CF_API_BASE = 'https://api.cloudflare.com/client/v4',
  cfAuthHeaders = (token, has_body = false) => {
    let header_li
    if (Array.isArray(token)) {
      const [email, key] = token
      if (!email || !key) throw Error('Missing Cloudflare Global Key credentials')
      header_li = [
        ['X-Auth-Email', String(email)],
        ['X-Auth-Key', String(key)]
      ]
    } else if (typeof token === 'string' && token.trim()) {
      header_li = [['Authorization', 'Bearer ' + token.trim()]]
    } else {
      throw Error('Missing Cloudflare API credentials')
    }
    if (has_body) header_li.push(['Content-Type', 'application/json'])
    return header_li
  },
  cfReq = async (token, path, method = 'GET', body, fetch_impl = fetch, signal) => {
    const has_body = body !== undefined,
      init = {
        method,
        headers: cfAuthHeaders(token, has_body),
        redirect: 'manual',
        signal: signal ?? AbortSignal.timeout(15000)
      }
    if (has_body) init.body = JSON.stringify(body)
    const res = await fetch_impl(CF_API_BASE + path, init),
      data = await res.json().catch(() => null)
    if (!res.ok || !data?.success) {
      const errors = Array.isArray(data?.errors) ? data.errors : [],
        detail = errors
          .map((item) => item.code)
          .filter(Number.isInteger)
          .join('; '),
        err = Error(
          'Cloudflare API ' +
            method +
            ' failed (' +
            res.status +
            '): ' +
            (detail || 'Invalid API response')
        )
      err.status = res.status
      err.apiCode = errors[0]?.code
      err.accessDenied =
        res.status === 403 &&
        errors.some(
          ({ code, message }) => code === 10000 || message === 'request is not authorized'
        )
      throw err
    }
    return data.result
  }
