// Hyperdrive PostgreSQL connection string validation and secret masking helpers.
export const PG_HOST = 0,
  PG_PORT = 1,
  PG_DATABASE = 2,
  PG_USER = 3,
  PG_PASSWORD = 4,
  PG_CACHE = 5,
  pgUrlParse = (raw, cache = false) => {
    const url = URL.parse(raw)
    if (!url || !['postgres:', 'postgresql:'].includes(url.protocol))
      throw Error('Expected a postgres:// or postgresql:// connection URL')
    const { hostname, port, username, password, pathname, hash, searchParams } = url
    if (!hostname || !username || !password || !pathname.slice(1) || hash)
      throw Error('PostgreSQL URL requires host, user, password, and database')
    if (searchParams.size && (searchParams.size !== 1 || searchParams.get('sslmode') !== 'require'))
      throw Error('Hyperdrive PostgreSQL URL only supports sslmode=require')
    return [
      hostname,
      Number(port || 5432),
      decodeURIComponent(pathname.slice(1)),
      decodeURIComponent(username),
      decodeURIComponent(password),
      Boolean(cache)
    ]
  },
  secretMask = (text) =>
    String(text ?? '')
      .replaceAll(/postgres(?:ql)?:\/\/([^:@/\s]+):([^@/\s]+)@/gi, 'postgresql://$1:***@')
      .replaceAll(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
