// Module-level upgrade engine backed by a single unified site_mod table.
import { identQuote, schemaAssert, schemaTable } from '@anydb.run/pg/schema'

const BASE_MARK = '__BASE_SCHEMA__',
  TENANT_MARK = '__TENANT_SCHEMA__',
  sqlTemplateApply = (tpl, tenant_schema, base_schema) =>
    tpl
      .replaceAll(TENANT_MARK, tenant_schema)
      .replaceAll(BASE_MARK, base_schema)

export const UNIT_NAME = 0,
  UNIT_DEP_LI = 1,
  UNIT_TABLE_LI = 2,
  UNIT_SQL_LI = 3,
  UNIT_INIT = 4,
  UNIT_EVT_LI = 5,
  UNIT_UPGRADE_LI = 6,
  UNIT_VER = 7,
  UTBL_NAME = 0,
  UTBL_SCOPE = 1,
  UTBL_DDL = 2,
  UTBL_FK_LI = 3,
  UUPG_VER = 0,
  UUPG_KIND = 1,
  UUPG_FN_OR_SQL = 2,
  BATCH_OPT_CONCURRENCY = 0,
  BATCH_OPT_SCHEMA_LI = 1,
  BATCH_OK_LI = 0,
  BATCH_SKIP_LI = 1,
  BATCH_FAIL_LI = 2,
  SYNC_APPLIED_LI = 0,
  SYNC_SKIPPED_LI = 1

const BATCH_DEF = [8, null],
  nowSec = () => Math.floor(Date.now() / 1000),
  txRun = async (query, fn) => {
    await query('BEGIN')
    try {
      const res = await fn()
      await query('COMMIT')
      return res
    } catch (err) {
      try {
        await query('ROLLBACK')
      } catch (roll_err) {
        err.cause = roll_err
      }
      throw err
    }
  },
  statementsSplit = (sql) => {
    const out_li = []
    let buf = '',
      in_single = false,
      in_double = false,
      dollar_tag = ''
    for (let i = 0; i < sql.length; ++i) {
      const ch = sql[i]
      if (dollar_tag) {
        if (sql.startsWith(dollar_tag, i)) {
          buf += dollar_tag
          i += dollar_tag.length - 1
          dollar_tag = ''
        } else buf += ch
        continue
      }
      if (!in_single && !in_double && ch === '-' && sql[i + 1] === '-') {
        while (i < sql.length && sql[i] !== '\n') ++i
        buf += '\n'
        continue
      }
      if (ch === "'" && !in_double) {
        in_single = !in_single
        buf += ch
        continue
      }
      if (ch === '"' && !in_single) {
        in_double = !in_double
        buf += ch
        continue
      }
      if (!in_single && !in_double && ch === '$') {
        const m = /^\$[a-zA-Z_0-9]*\$/.exec(sql.slice(i))
        if (m) {
          dollar_tag = m[0]
          buf += dollar_tag
          i += dollar_tag.length - 1
          continue
        }
      }
      if (!in_single && !in_double && ch === ';') {
        const stmt = buf.trim()
        if (stmt) out_li.push(stmt)
        buf = ''
        continue
      }
      buf += ch
    }
    const tail = buf.trim()
    if (tail) out_li.push(tail)
    return out_li
  },
  sqlExecMulti = async (query, sql) => {
    const stmt_li = statementsSplit(sql)
    for (let i = 0; i < stmt_li.length; ++i) await query(stmt_li[i])
  }

export const siteModInit = async (query, base_schema) => {
    const base_q = identQuote(schemaAssert(base_schema)),
      tbl = schemaTable(base_schema, 'site_mod')
    await query('CREATE SCHEMA IF NOT EXISTS ' + base_q)
    await query(
      'CREATE TABLE IF NOT EXISTS ' +
        tbl +
        ' (site_id u64 NOT NULL, mod_name TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT true, version u32 NOT NULL DEFAULT 1::u32, updated_at u64 NOT NULL DEFAULT 0::u64, evt_id u64 NOT NULL DEFAULT 0::u64, PRIMARY KEY (site_id, mod_name))'
    )
  },
  modClosureResolve = (mod_name_li, mod_map) => {
    const done = new Set(),
      visiting = new Set(),
      out_li = [],
      visit = (name) => {
        if (done.has(name)) return
        if (visiting.has(name))
          throw Error('Circular module dependency involving ' + name)
        const unit = mod_map.get(name)
        if (!unit) throw Error('Unknown module in closure: ' + name)
        visiting.add(name)
        for (const dep of unit[UNIT_DEP_LI]) visit(dep)
        visiting.delete(name)
        done.add(name)
        out_li.push(unit)
      }
    for (let i = 0; i < mod_name_li.length; ++i) visit(mod_name_li[i])
    return out_li
  },
  tableOrderResolve = (unit_li) => {
    const by_name = new Map()
    for (const unit of unit_li) {
      for (const tbl of unit[UNIT_TABLE_LI])
        by_name.set(tbl[UTBL_NAME], [unit[UNIT_NAME], tbl])
    }
    const done = new Set(),
      visiting = new Set(),
      out_li = [],
      visit = (name) => {
        if (done.has(name) || !by_name.has(name)) return
        if (visiting.has(name))
          throw Error('Circular foreign key involving table ' + name)
        visiting.add(name)
        const [, tbl] = by_name.get(name)
        for (const fk of tbl[UTBL_FK_LI]) visit(fk)
        visiting.delete(name)
        done.add(name)
        out_li.push(by_name.get(name))
      }
    for (const name of by_name.keys()) visit(name)
    return out_li
  },
  versionRead = async (query, base_schema, site_id = 0n) => {
    const tbl = schemaTable(base_schema, 'site_mod'),
      row_li = await query(
        'SELECT mod_name, version FROM ' + tbl + ' WHERE site_id = $1::u64',
        [site_id]
      ),
      map = new Map()
    for (let i = 0; i < row_li.length; ++i) {
      const [mod_name, ver] = row_li[i]
      map.set(mod_name, Number(ver))
    }
    return map
  },
  siteModWrite = (query, base_schema, site_id, mod_name, ver, evt_id = 0n) =>
    query(
      'INSERT INTO ' +
        schemaTable(base_schema, 'site_mod') +
        ' (site_id, mod_name, enabled, version, updated_at, evt_id) ' +
        'VALUES ($1::u64, $2, true, $3::u32, $4::u64, $5::u64) ' +
        'ON CONFLICT (site_id, mod_name) DO UPDATE SET enabled = true, version = EXCLUDED.version, updated_at = EXCLUDED.updated_at, evt_id = CASE WHEN EXCLUDED.evt_id > 0::u64 THEN EXCLUDED.evt_id ELSE ' +
        schemaTable(base_schema, 'site_mod') +
        '.evt_id END',
      [site_id, mod_name, ver, nowSec(), evt_id]
    ),
  schemaSync = async (
    query,
    schema,
    base_schema,
    mod_name_li,
    mod_map,
    scope_filter = 0,
    site_id = 0n,
    evt_id = 0n
  ) => {
    schemaAssert(schema)
    schemaAssert(base_schema)
    await siteModInit(query, base_schema)
    await query('SELECT pg_advisory_lock(hashtext($1))', [schema])
    const applied_li = [],
      skipped_li = []
    try {
      await query('CREATE SCHEMA IF NOT EXISTS ' + identQuote(schema))
      const unit_li = modClosureResolve(mod_name_li, mod_map),
        ordered_li = tableOrderResolve(unit_li),
        ver_map = await versionRead(query, base_schema, site_id)
      // Phase 1: create tables for all newly installed modules in FK order.
      const new_mod_set = new Set()
      for (const unit of unit_li) {
        const mod_name = unit[UNIT_NAME]
        if (ver_map.get(mod_name) === undefined) new_mod_set.add(mod_name)
      }
      if (new_mod_set.size) {
        await txRun(query, async () => {
          for (const [mod_name, tbl] of ordered_li) {
            if (!new_mod_set.has(mod_name)) continue
            if (scope_filter && tbl[UTBL_SCOPE] !== scope_filter) continue
            await sqlExecMulti(
              query,
              sqlTemplateApply(tbl[UTBL_DDL], schema, base_schema)
            )
          }
          for (const unit of unit_li) {
            const mod_name = unit[UNIT_NAME]
            if (!new_mod_set.has(mod_name)) continue
            const max_ver = unit[UNIT_VER] ?? 1
            await siteModWrite(
              query,
              base_schema,
              site_id,
              mod_name,
              max_ver,
              evt_id
            )
            applied_li.push([schema, mod_name, 0, max_ver])
          }
        })
      }
      // Phase 2: upgrade existing modules step by step.
      for (const unit of unit_li) {
        const mod_name = unit[UNIT_NAME]
        if (new_mod_set.has(mod_name)) continue
        const max_ver = unit[UNIT_VER] ?? 1,
          cur_ver = ver_map.get(mod_name)
        if (cur_ver > max_ver)
          throw Error(
            'Refusing downgrade for ' +
              schema +
              ' (' +
              mod_name +
              '): db version ' +
              cur_ver +
              ' > code version ' +
              max_ver
          )
        if (cur_ver === max_ver) {
          if (evt_id > 0n)
            await siteModWrite(
              query,
              base_schema,
              site_id,
              mod_name,
              cur_ver,
              evt_id
            )
          skipped_li.push([schema, mod_name, cur_ver])
          continue
        }
        const upg_li = unit[UNIT_UPGRADE_LI] ?? [],
          step_map = new Map(upg_li.map((item) => [item[UUPG_VER], item]))
        for (let ver = cur_ver + 1; ver <= max_ver; ++ver) {
          const step = step_map.get(ver)
          if (!step)
            throw Error(
              'Missing upgrade script ' +
                ver +
                ' for ' +
                schema +
                ' (' +
                mod_name +
                ')'
            )
          try {
            await txRun(query, async () => {
              if (step[UUPG_KIND] === 'js')
                await step[UUPG_FN_OR_SQL](query, schema, base_schema)
              else
                await sqlExecMulti(
                  query,
                  sqlTemplateApply(step[UUPG_FN_OR_SQL], schema, base_schema)
                )
              await siteModWrite(
                query,
                base_schema,
                site_id,
                mod_name,
                ver,
                evt_id
              )
            })
            applied_li.push([schema, mod_name, ver - 1, ver])
          } catch (err) {
            const wrapped = Error(
              'Module upgrade failed: ' +
                schema +
                ' / ' +
                mod_name +
                ' (' +
                (ver - 1) +
                ' -> ' +
                ver +
                '): ' +
                err.message
            )
            wrapped.cause = err
            wrapped.location = [schema, mod_name, ver - 1, ver]
            throw wrapped
          }
        }
      }
      for (const unit of unit_li) {
        const sql_li = unit[UNIT_SQL_LI]
        for (let i = 0; i < sql_li.length; ++i)
          await sqlExecMulti(
            query,
            sqlTemplateApply(sql_li[i], schema, base_schema)
          )
        if (unit[UNIT_INIT]) await unit[UNIT_INIT](query, schema, base_schema)
      }
    } finally {
      await query('SELECT pg_advisory_unlock(hashtext($1))', [schema])
    }
    return [applied_li, skipped_li]
  },
  schemaDrop = async (query, schema, base_schema, site_id) => {
    schemaAssert(schema)
    schemaAssert(base_schema)
    await query('DROP SCHEMA IF EXISTS ' + identQuote(schema) + ' CASCADE')
    await query(
      'DELETE FROM ' +
        schemaTable(base_schema, 'site_mod') +
        ' WHERE site_id = $1::u64',
      [site_id]
    )
  },
  tenantPlanLoad = async (query, base_schema, filter_li) => {
    const site_tbl = schemaTable(base_schema, 'site'),
      mod_tbl = schemaTable(base_schema, 'site_mod'),
      row_li = await query(
        'SELECT s.id::text AS id, s.schema_name, m.mod_name FROM ' +
          site_tbl +
          ' s JOIN ' +
          mod_tbl +
          ' m ON m.site_id = s.id AND m.enabled = true ORDER BY s.schema_name, m.mod_name',
        [],
        [['id', BigInt]]
      ),
      filter_set = filter_li?.length ? new Set(filter_li) : null,
      by_schema = new Map()
    for (let i = 0; i < row_li.length; ++i) {
      const [site_id, schema, mod_name] = row_li[i]
      if (filter_set && !filter_set.has(schema)) continue
      let entry = by_schema.get(schema)
      if (!entry) {
        entry = [site_id, []]
        by_schema.set(schema, entry)
      }
      entry[1].push(mod_name)
    }
    return by_schema
  },
  tenantNeedsUpgrade = (ver_map, mod_name_li, mod_map) => {
    const unit_li = modClosureResolve(mod_name_li, mod_map)
    for (const unit of unit_li) {
      const mname = unit[UNIT_NAME],
        cur = ver_map.get(mname)
      if (cur === undefined || cur !== (unit[UNIT_VER] ?? 1)) return true
    }
    return false
  },
  tenantUpgradeBatch = async (query_open, base_schema, mod_map, opt_li = []) => {
    let cfg = BATCH_DEF
    if (opt_li?.length) {
      cfg = BATCH_DEF.slice()
      for (const [k, v] of opt_li) cfg[k] = v
    }
    const [raw_concurrency, filter_li] = cfg,
      concurrency = Math.max(1, Number(raw_concurrency)),
      ok_li = [],
      skip_li = [],
      fail_li = []
    let plan_map
    {
      await using db = await query_open()
      const [query] = db
      await siteModInit(query, base_schema)
      plan_map = await tenantPlanLoad(query, base_schema, filter_li)
    }
    const entry_li = [...plan_map.entries()]
    let cursor = 0
    const worker = async () => {
      while (cursor < entry_li.length) {
        const [schema, [site_id, mod_name_li]] = entry_li[cursor++]
        try {
          await using db = await query_open()
          const [query] = db,
            ver_map = await versionRead(query, base_schema, site_id)
          if (!tenantNeedsUpgrade(ver_map, mod_name_li, mod_map)) {
            skip_li.push(schema)
            continue
          }
          const [applied_li] = await schemaSync(
            query,
            schema,
            base_schema,
            mod_name_li,
            mod_map,
            2,
            site_id
          )
          ok_li.push([schema, applied_li])
        } catch (err) {
          const loc = err.location ?? [schema, '', 0, 0]
          fail_li.push([...loc, err])
        }
      }
    }
    const task_li = []
    for (let i = 0; i < Math.min(concurrency, entry_li.length); ++i)
      task_li.push(worker())
    await Promise.all(task_li)
    return [ok_li, skip_li, fail_li]
  }
