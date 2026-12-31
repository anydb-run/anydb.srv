// Return the driver's original row arrays, without the D1 result envelope.
import { CONN_CLOSE, CONN_EXTENDED, pgConnOpen } from './pgConn.js'
import { pgTargetOptResolve } from './pgUrl.js'
import { paramEncode, u64Decode } from './u64.js'

const open = async (connect, ssl, target, opt_li = []) => {
  const conn = await pgConnOpen(connect, pgTargetOptResolve(target, opt_li, ssl)),
    query = async (sql, param_li = [], u64_li = []) => {
      const [col_li, row_li] = await conn[CONN_EXTENDED](sql, paramEncode(param_li))
      return u64_li.length
        ? u64Decode(
            row_li,
            col_li.map(([name]) => name),
            u64_li
          )
        : row_li
    },
    end = conn[CONN_CLOSE],
    handle = [query, end]
  Object.defineProperty(handle, Symbol.asyncDispose, { value: end })
  return handle
}

export default open
