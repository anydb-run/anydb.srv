// Node and Bun TCP/TLS socket adapter delegating to @anydb.run/connect/node/{tls,starttls}.

import { ERR_TLS as CONN_ERR_TLS } from '@anydb.run/connect/err'
import nodeStartTls from '@anydb.run/connect/node/starttls'
import nodeTls from '@anydb.run/connect/node/tls'

import { ERR_SOCKET, ERR_TLS, pgErr } from './pgErr.js'
import { optUnpack } from './pgOpt.js'

const SOCK_NODE_DEF = ['127.0.0.1', 5432, false, undefined, undefined, false],
  wrapErr = (err) =>
    pgErr(err?.code === CONN_ERR_TLS ? ERR_TLS : ERR_SOCKET, err?.message ?? String(err)),
  sockWrap = (sock) => {
    const [rawRead, rawWrite, end, close, rawStartTls] = sock
    return [
      async () => {
        try {
          return await rawRead()
        } catch (err) {
          throw wrapErr(err)
        }
      },
      async (bytes) => {
        try {
          await rawWrite(bytes)
        } catch (err) {
          throw wrapErr(err)
        }
      },
      end,
      close,
      async (tls_server_name) => {
        if (!rawStartTls) throw pgErr(ERR_TLS, 'STARTTLS not available on this socket')
        try {
          await rawStartTls(tls_server_name)
        } catch (err) {
          throw wrapErr(err)
        }
      }
    ]
  }

export const sockNodeConnect = async (opt_li) => {
  const [host, port, raw_tls, raw_server_name, ca, raw_insecure] = optUnpack(SOCK_NODE_DEF, opt_li),
    use_tls = Boolean(raw_tls),
    server_name = raw_server_name ?? host,
    insecure = Boolean(raw_insecure),
    tls_opt = [server_name, ca, insecure]
  try {
    return sockWrap(
      use_tls ? await nodeTls(host, port, 0, tls_opt) : await nodeStartTls(host, port, 0, tls_opt)
    )
  } catch (err) {
    throw wrapErr(err)
  }
}
