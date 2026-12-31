// Compatibility adapter for in-process bindings. No PostgreSQL wire imports.
import { ERR_CLOSED, ERR_CONFIG, pgErr } from './pgErr.js'
import { ASYNC_DISPOSE, rawColumnNamesGet, stmtMake, stmtSpecGet } from './stmt.js'

export const isD1Binding = (target) => Boolean(target) && typeof target.prepare === 'function'

const metaNormalize = (meta, row_cnt, default_changes = 0) => {
    const src = meta || {}
    return {
      duration: typeof src.duration === 'number' ? src.duration : 0,
      changes: typeof src.changes === 'number' ? src.changes : default_changes,
      last_row_id: src.last_row_id === undefined ? null : src.last_row_id,
      rows_read: typeof src.rows_read === 'number' ? src.rows_read : row_cnt,
      rows_written: typeof src.rows_written === 'number' ? src.rows_written : default_changes
    }
  },
  inprocNativeStmt = (binding, sql, param_li) => {
    const prepared = binding.prepare(sql)
    return param_li.length > 0 ? prepared.bind(...param_li) : prepared
  },
  inprocAllNormalize = (raw) => {
    if (Array.isArray(raw))
      return {
        success: true,
        results: raw,
        meta: metaNormalize(null, raw.length)
      }
    const result_li = raw?.results ?? raw?.rows ?? [],
      meta = metaNormalize(raw?.meta, result_li.length)
    return { success: raw?.success !== false, results: result_li, meta }
  },
  inprocAll = async (binding, sql, param_li) => {
    const stmt = inprocNativeStmt(binding, sql, param_li)
    if (typeof stmt.all === 'function') return inprocAllNormalize(await stmt.all())
    if (typeof stmt.raw === 'function') {
      const row_li = await stmt.raw()
      return {
        success: true,
        results: row_li,
        meta: metaNormalize(null, row_li.length)
      }
    }
    throw pgErr(ERR_CONFIG, 'binding statement has no all() or raw()')
  },
  inprocRaw = async (binding, sql, param_li, opt_li) => {
    const stmt = inprocNativeStmt(binding, sql, param_li),
      with_names = rawColumnNamesGet(opt_li)
    if (typeof stmt.raw === 'function') {
      const row_li = await stmt.raw(with_names ? { columnNames: true } : undefined)
      if (Array.isArray(row_li)) return row_li
    }
    const res = await inprocAll(binding, sql, param_li),
      row_li = res.results.map((row) => (Array.isArray(row) ? row : Object.values(row)))
    if (with_names) {
      const first = row_li[0]
      if (first) row_li.unshift(Object.keys(res.results[0]))
    }
    return row_li
  },
  inprocFirst = async (binding, sql, param_li, col) => {
    const res = await inprocAll(binding, sql, param_li),
      row = res.results[0]
    if (row === undefined) return null
    if (col === undefined) return row
    return row[col] ?? null
  },
  inprocRun = async (binding, sql, param_li) => {
    const stmt = inprocNativeStmt(binding, sql, param_li)
    if (typeof stmt.run === 'function') {
      const raw = await stmt.run(),
        meta = metaNormalize(raw?.meta, 0, raw?.meta?.changes ?? 0)
      return { success: raw?.success !== false, results: [], meta }
    }
    const res = await inprocAll(binding, sql, param_li)
    return { success: res.success, results: [], meta: res.meta }
  },
  inprocExecRaw = async (binding, sql) => {
    if (typeof binding.exec === 'function') {
      const res = await binding.exec(sql)
      return {
        count: typeof res?.count === 'number' ? res.count : 0,
        duration: typeof res?.duration === 'number' ? res.duration : 0
      }
    }
    const stmt = inprocNativeStmt(binding, sql, [])
    if (typeof stmt.run === 'function') await stmt.run()
    else if (typeof stmt.all === 'function') await stmt.all()
    return { count: 1, duration: 0 }
  },
  inprocBatch = async (binding, stmt_li) => {
    if (stmt_li.length === 0) return []
    if (typeof binding.batch === 'function') {
      const native_li = stmt_li.map((stmt) => {
          const [sql, param_li] = stmtSpecGet(stmt)
          return inprocNativeStmt(binding, sql, param_li)
        }),
        res_li = await binding.batch(native_li)
      return res_li.map((res) => inprocAllNormalize(res))
    }
    if (typeof binding.begin === 'function') {
      return await binding.begin(async (tx_raw) => {
        const tx = wrapInProcessInternal(tx_raw, false),
          out_li = []
        for (let i = 0; i < stmt_li.length; ++i) {
          const [sql, param_li] = stmtSpecGet(stmt_li[i])
          out_li.push(
            await tx
              .prepare(sql)
              .bind(...param_li)
              .all()
          )
        }
        return out_li
      })
    }
    const out_li = []
    for (let i = 0; i < stmt_li.length; ++i) {
      const [sql, param_li] = stmtSpecGet(stmt_li[i])
      out_li.push(await inprocAll(binding, sql, param_li))
    }
    return out_li
  },
  wrapInProcessInternal = (binding, allow_tx) => {
    let closed = false
    const assertOpen = () => {
        if (closed) throw pgErr(ERR_CLOSED, 'database handle closed')
      },
      all = async (sql, param_li) => {
        assertOpen()
        return inprocAll(binding, sql, param_li)
      },
      first = async (sql, param_li, col) => {
        assertOpen()
        return inprocFirst(binding, sql, param_li, col)
      },
      raw = async (sql, param_li, opt_li) => {
        assertOpen()
        return inprocRaw(binding, sql, param_li, opt_li)
      },
      run = async (sql, param_li) => {
        assertOpen()
        return inprocRun(binding, sql, param_li)
      },
      op_li = [all, first, raw, run],
      db = {
        prepare: (sql) => stmtMake(op_li, sql, []),
        batch: async (stmt_li) => {
          assertOpen()
          return inprocBatch(binding, stmt_li)
        },
        exec: async (sql) => {
          assertOpen()
          return inprocExecRaw(binding, sql)
        },
        begin: async (fn) => {
          assertOpen()
          if (!allow_tx) throw pgErr(ERR_CONFIG, 'nested transaction is not supported')
          if (typeof binding.begin === 'function') {
            return await binding.begin(async (tx_raw) => {
              const tx = wrapInProcessInternal(tx_raw, false)
              return await fn(tx)
            })
          }
          await inprocExecRaw(binding, 'BEGIN')
          try {
            const res = await fn(wrapInProcessInternal(binding, false))
            await inprocExecRaw(binding, 'COMMIT')
            return res
          } catch (err) {
            try {
              await inprocExecRaw(binding, 'ROLLBACK')
            } catch (roll_err) {
              err.cause = roll_err
            }
            throw err
          }
        },
        end: async () => {
          if (closed) return
          closed = true
          if (typeof binding.end === 'function') await binding.end()
        }
      }
    db[ASYNC_DISPOSE] = () => db.end()
    return db
  }

export const d1WrapInProcess = (binding) => {
  if (!isD1Binding(binding)) throw pgErr(ERR_CONFIG, 'target is not a D1-style binding')
  return wrapInProcessInternal(binding, true)
}
