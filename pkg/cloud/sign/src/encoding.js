// Web Standard UTF-8, hex, and RFC 3986 percent-encoding helpers.
const ENC = new TextEncoder(),
  DEC = new TextDecoder(),
  SUB_CHAR_RE = /[!'()*]/g,
  escape = (val) =>
    encodeURIComponent(String(val)).replace(
      SUB_CHAR_RE,
      (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase()
    )

export const utf8 = (str) => ENC.encode(str),
  textDecode = (bytes) => DEC.decode(bytes),
  hex = (bytes) => {
    let out = ''
    for (let i = 0; i < bytes.length; ++i) out += bytes[i].toString(16).padStart(2, '0')
    return out
  },
  rfc3986 = escape,
  pathEncode = (path) => path.split('/').map(escape).join('/')
