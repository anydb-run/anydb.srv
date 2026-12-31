// The binding belongs to the Worker. Never open or close a network connection.
import { ERR_CLOSED, ERR_CONFIG, pgErr } from './pgErr.js'
import { paramEncode, u64Decode } from './u64.js'

const open = (binding) => {
  if (typeof binding?.prepare !== 'function')
    throw pgErr(ERR_CONFIG, 'expected an AnyDB Worker database binding')
  let closed = false
  const query = async (sql, param_li = [], u64_li = []) => {
      if (closed) throw pgErr(ERR_CLOSED, 'database handle closed')
      const stmt = binding.prepare(sql),
        bound = param_li.length ? stmt.bind(...paramEncode(param_li)) : stmt
      if (!u64_li.length) return bound.raw()
      const row_li = await bound.raw({ columnNames: true }),
        name_li = row_li.shift()
      return u64Decode(row_li, name_li, u64_li)
    },
    end = () => {
      closed = true
    },
    handle = [query, end]
  Object.defineProperty(handle, Symbol.asyncDispose, { value: end })
  return handle
}

export default open
