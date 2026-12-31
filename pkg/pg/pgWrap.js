// Compatibility adapter for PostgreSQL wire connections.
import { CONN_BATCH, CONN_CLOSE, CONN_EXTENDED, CONN_SIMPLE } from './pgConn.js'
import { cmdTagParse } from './pgWire.js'
import { ERR_CLOSED, ERR_CONFIG, pgErr } from './pgErr.js'
import { ASYNC_DISPOSE, rawColumnNamesGet, stmtMake, stmtSpecGet } from './stmt.js'

const WRITE_CMD = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'COPY']),
  pgMetaFrom = (row_cnt, tag, duration) => {
    const [cmd, cnt, oid] = cmdTagParse(tag || ''),
      written = WRITE_CMD.has(String(cmd).toUpperCase())
    return {
      duration,
      changes: written ? cnt : 0,
      last_row_id: oid,
      rows_read: row_cnt,
      rows_written: written ? cnt : 0
    }
  },
  colsNameGet = (col_li) => col_li.map((col) => col[0]),
  rowsObjectBuild = (col_li, row_li) => {
    const name_li = colsNameGet(col_li),
      out = []
    for (let r = 0; r < row_li.length; ++r) {
      const row = row_li[r],
        obj = {}
      for (let c = 0; c < name_li.length; ++c) obj[name_li[c]] = row[c]
      out.push(obj)
    }
    return out
  },
  pgAllResult = (res, duration) => {
    const [col_li, row_li, tag] = res,
      rows = rowsObjectBuild(col_li, row_li)
    return {
      success: true,
      results: rows,
      meta: pgMetaFrom(rows.length, tag, duration)
    }
  },
  wrapPgInternal = (conn, allow_tx) => {
    let closed = false
    const assertOpen = () => {
        if (closed) throw pgErr(ERR_CLOSED, 'database handle closed')
      },
      all = async (sql, param_li) => {
        assertOpen()
        const started = Date.now(),
          res = await conn[CONN_EXTENDED](sql, param_li)
        return pgAllResult(res, Date.now() - started)
      },
      first = async (sql, param_li, col) => {
        assertOpen()
        const res = await conn[CONN_EXTENDED](sql, param_li),
          [col_li, row_li] = res,
          row = row_li[0]
        if (row === undefined) return null
        if (col === undefined) {
          const obj = {}
          for (let i = 0; i < col_li.length; ++i) obj[col_li[i][0]] = row[i]
          return obj
        }
        const idx = col_li.findIndex((item) => item[0] === col)
        return idx >= 0 ? (row[idx] ?? null) : null
      },
      raw = async (sql, param_li, opt_li) => {
        assertOpen()
        const [col_li, row_li] = await conn[CONN_EXTENDED](sql, param_li)
        if (rawColumnNamesGet(opt_li)) row_li.unshift(colsNameGet(col_li))
        return row_li
      },
      run = async (sql, param_li) => {
        assertOpen()
        const started = Date.now(),
          res = await conn[CONN_EXTENDED](sql, param_li)
        return {
          success: true,
          results: [],
          meta: pgMetaFrom(0, res[2], Date.now() - started)
        }
      },
      op_li = [all, first, raw, run],
      db = {
        prepare: (sql) => stmtMake(op_li, sql, []),
        batch: async (stmt_li) => {
          assertOpen()
          if (stmt_li.length === 0) return []
          const item_li = stmt_li.map((stmt) => stmtSpecGet(stmt)),
            started = Date.now(),
            res_li = await conn[CONN_BATCH](item_li),
            total = Date.now() - started,
            each = Math.floor(total / Math.max(1, res_li.length))
          return res_li.map((res) => pgAllResult(res, each))
        },
        exec: async (sql) => {
          assertOpen()
          const started = Date.now(),
            res_li = await conn[CONN_SIMPLE](sql)
          let count = 0
          for (let i = 0; i < res_li.length; ++i) if (res_li[i][2] !== 'EMPTY') ++count
          return { count, duration: Date.now() - started }
        },
        begin: async (fn) => {
          assertOpen()
          if (!allow_tx) throw pgErr(ERR_CONFIG, 'nested transaction is not supported')
          await conn[CONN_SIMPLE]('BEGIN')
          try {
            const res = await fn(wrapPgInternal(conn, false))
            await conn[CONN_SIMPLE]('COMMIT')
            return res
          } catch (err) {
            try {
              await conn[CONN_SIMPLE]('ROLLBACK')
            } catch (roll_err) {
              err.cause = roll_err
            }
            throw err
          }
        },
        end: async () => {
          if (closed) return
          closed = true
          await conn[CONN_CLOSE]()
        }
      }
    db[ASYNC_DISPOSE] = () => db.end()
    return db
  }

export const d1WrapPg = (conn) => wrapPgInternal(conn, true)
