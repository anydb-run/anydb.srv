// Fixed 2x Retina AVIF proxy URL builder with strict width whitelist.
export const LOGO_WIDTH_SET = new Set([32, 48, 64, 96, 128, 256]),
  logoUrl = (origin, hash_b64, x, y, size, width) => {
    if (!LOGO_WIDTH_SET.has(width)) throw Error('Unsupported logo width: ' + String(width))
    return (
      origin.replace(/\/+$/, '') +
      '/img/' +
      hash_b64 +
      '/' +
      x +
      '-' +
      y +
      '-' +
      size +
      '/' +
      width +
      '.avif'
    )
  }
