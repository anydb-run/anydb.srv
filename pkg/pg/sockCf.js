// workerd and Hyperdrive socket adapter delegating to @anydb.run/connect/cf/{tls,starttls}.

import cfStartTls from '@anydb.run/connect/cf/starttls'
import cfTls from '@anydb.run/connect/cf/tls'
import { ERR_TLS as CONN_ERR_TLS } from '@anydb.run/connect/err'

import { ERR_SOCKET, ERR_TLS, pgErr } from './pgErr.js'
import { optUnpack } from './pgOpt.js'

const SOCK_CF_DEF = ['127.0.0.1', 5432, false],
  wrapErr = (err) =>
    pgErr(err?.code === CONN_ERR_TLS ? ERR_TLS : ERR_SOCKET, err?.message ?? String(err)),
  sockWrap = (sock) => {
    const [read, write, end, close, rawStartTls] = sock
    return [
      read,
      async (bytes) => {
        try {
          await write(bytes)
        } catch (err) {
          throw wrapErr(err)
        }
      },
      end,
      close,
      async (tls_server_name) => {
        if (!rawStartTls) throw pgErr(ERR_TLS, 'STARTTLS is not supported by this socket')
        try {
          await rawStartTls(tls_server_name)
        } catch (err) {
          throw wrapErr(err)
        }
      }
    ]
  }

export const sockCfConnect = async (opt_li) => {
  const [host, port, raw_tls] = optUnpack(SOCK_CF_DEF, opt_li),
    use_tls = Boolean(raw_tls)
  try {
    return sockWrap(use_tls ? await cfTls(host, port) : await cfStartTls(host, port))
  } catch (err) {
    throw wrapErr(err)
  }
}
