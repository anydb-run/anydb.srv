// Statement metadata shared by both compatibility adapters.
import { ERR_CONFIG, pgErr } from './pgErr.js'

const STMT_SPEC = Symbol('anydbStmtSpec'),
  RAW_OPT_COLUMN_NAMES = 1

export const ASYNC_DISPOSE = Symbol.asyncDispose,
  rawColumnNamesGet = (opt_li) => {
    if (!opt_li) return false
    if (Array.isArray(opt_li)) {
      for (const [k, v] of opt_li) {
        if (k === RAW_OPT_COLUMN_NAMES) return Boolean(v)
      }
      return false
    }
    return Boolean(opt_li.columnNames)
  },
  stmtMake = (ops, sql, param_li) => {
    const stmt = {
      bind: (...next_li) => stmtMake(ops, sql, next_li),
      all: () => ops[0](sql, param_li),
      first: (col) => ops[1](sql, param_li, col),
      raw: (opt_li) => ops[2](sql, param_li, opt_li),
      run: () => ops[3](sql, param_li)
    }
    Object.defineProperty(stmt, STMT_SPEC, {
      value: [sql, param_li],
      enumerable: false
    })
    return stmt
  },
  stmtSpecGet = (stmt) => {
    const spec = stmt?.[STMT_SPEC]
    if (!Array.isArray(spec)) throw pgErr(ERR_CONFIG, 'batch item is not a prepared statement')
    return spec
  }
