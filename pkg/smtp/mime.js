// Pure Uint8Array MIME builder, RFC 2047 encoder, and anti-smuggling SMTP dot-stuffer.

const ENC = new TextEncoder(),
  SAFE_ASCII_RE = /^[\x20-\x7e]*$/,
  randId = () =>
    crypto.getRandomValues(new Uint8Array(8)).toBase64({ alphabet: 'base64url', omitPadding: true })

export const headerStrip = (val = '') => val.replaceAll(/[\r\n]/g, '').trim(),
  addrSanitize = (raw) => {
    const clean = raw.replaceAll(/[\r\n<>]/g, '').trim()
    if (!clean || !clean.includes('@') || /\s/.test(clean))
      throw Error('Invalid email address: ' + clean)
    return clean
  },
  b64Encode = (bytes) => bytes.toBase64(),
  b64Wrap = (bytes) => {
    const raw = b64Encode(bytes)
    if (raw.length <= 76) return raw
    const line_li = []
    for (let i = 0; i < raw.length; i += 76) line_li.push(raw.slice(i, i + 76))
    return line_li.join('\r\n')
  },
  wordEncode = (raw) => {
    const text = headerStrip(raw)
    if (!text) return ''
    if (SAFE_ASCII_RE.test(text) && !text.includes('=?')) return text
    const chunk_li = []
    let buf = '',
      buf_len = 0
    for (const ch of text) {
      const cp = ch.codePointAt(0),
        char_len = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
      if (buf && buf_len + char_len > 45) {
        chunk_li.push('=?UTF-8?B?' + b64Encode(ENC.encode(buf)) + '?=')
        buf = ''
        buf_len = 0
      }
      buf += ch
      buf_len += char_len
    }
    if (buf) chunk_li.push('=?UTF-8?B?' + b64Encode(ENC.encode(buf)) + '?=')
    return chunk_li.join('\r\n ')
  },
  fromHeaderFormat = (sender, sender_name) => {
    const addr = addrSanitize(sender),
      label = wordEncode(sender_name)
    return label ? label + ' <' + addr + '>' : '<' + addr + '>'
  },
  msgIdCreate = (sender) => {
    const addr = addrSanitize(sender),
      domain = addr.slice(addr.lastIndexOf('@') + 1) || 'localhost'
    return '<' + Date.now() + '.' + randId() + '@' + domain + '>'
  },
  mimeBuild = (sender, sender_name, to_li, subject, text, html) => {
    const safe_to_li = to_li.map((addr) => addrSanitize(addr)),
      header_li = [
        'From: ' + fromHeaderFormat(sender, sender_name),
        'To: ' + safe_to_li.join(', '),
        'Subject: ' + wordEncode(subject),
        'Date: ' + new Date().toUTCString(),
        'Message-ID: ' + msgIdCreate(sender),
        'MIME-Version: 1.0'
      ]
    let body = ''
    if (text && html) {
      const boundary = '----=_AnyDB_' + randId()
      header_li.push('Content-Type: multipart/alternative; boundary="' + boundary + '"')
      body =
        '--' +
        boundary +
        '\r\n' +
        'Content-Type: text/plain; charset=UTF-8\r\n' +
        'Content-Transfer-Encoding: base64\r\n\r\n' +
        b64Wrap(ENC.encode(text)) +
        '\r\n--' +
        boundary +
        '\r\n' +
        'Content-Type: text/html; charset=UTF-8\r\n' +
        'Content-Transfer-Encoding: base64\r\n\r\n' +
        b64Wrap(ENC.encode(html)) +
        '\r\n--' +
        boundary +
        '--'
    } else if (html) {
      header_li.push('Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64')
      body = b64Wrap(ENC.encode(html))
    } else {
      header_li.push('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64')
      body = b64Wrap(ENC.encode(text ?? ''))
    }
    return ENC.encode(header_li.join('\r\n') + '\r\n\r\n' + body)
  },
  // Normalize bare CR/LF to CRLF, dot-stuff leading dots (incl. bare CR + dot), and terminate with CRLF.CRLF.
  dotStuff = (raw_bytes) => {
    const src = typeof raw_bytes === 'string' ? ENC.encode(raw_bytes) : raw_bytes
    let out = new Uint8Array(src.length + 16),
      pos = 0,
      prev = -1
    const push = (byte) => {
      if (pos === out.length) {
        const next = new Uint8Array(out.length * 2)
        next.set(out)
        out = next
      }
      out[pos++] = byte
    }
    for (let i = 0; i < src.length; ++i) {
      const byte = src[i]
      if (prev === 0x0d && byte !== 0x0a) {
        push(0x0a)
        if (byte === 0x2e) push(0x2e)
      } else if (byte === 0x0a && prev !== 0x0d) {
        push(0x0d)
      } else if (byte === 0x2e && (prev === 0x0a || prev === -1)) {
        push(0x2e)
      }
      push(byte)
      prev = byte
    }
    if (prev === 0x0a) {
      push(0x2e)
      push(0x0d)
      push(0x0a)
    } else if (prev === 0x0d) {
      push(0x0a)
      push(0x2e)
      push(0x0d)
      push(0x0a)
    } else {
      push(0x0d)
      push(0x0a)
      push(0x2e)
      push(0x0d)
      push(0x0a)
    }
    return out.subarray(0, pos)
  }
