// Catalog snapshot comparator verifying fresh DDL matches sequential upgrades.
import { identQuote, schemaAssert } from '@anydb.run/pg/schema'

const snapshotLoad = async (query, schema, base_schema) => {
    const col_li = await query(
        'SELECT table_name, column_name, udt_name, is_nullable, COALESCE(column_default, \'\') ' +
          'FROM information_schema.columns WHERE table_schema = $1 ' +
          'ORDER BY table_name, column_name',
        [schema]
      ),
      con_li = await query(
        'SELECT cl.relname, c.contype::text, ' +
          'pg_get_constraintdef(c.oid, true) ' +
          'FROM pg_catalog.pg_constraint c ' +
          'JOIN pg_catalog.pg_class cl ON cl.oid = c.conrelid ' +
          'JOIN pg_catalog.pg_namespace n ON n.oid = cl.relnamespace ' +
          'WHERE n.nspname = $1 ORDER BY cl.relname, c.contype, pg_get_constraintdef(c.oid, true)',
        [schema]
      ),
      idx_li = await query(
        'SELECT tablename, indexdef FROM pg_catalog.pg_indexes ' +
          'WHERE schemaname = $1 ORDER BY tablename, indexdef',
        [schema]
      ),
      norm = (val) =>
        String(val)
          .replaceAll(schema, '<SCHEMA>')
          .replaceAll(base_schema, '<BASE>')
    return [
      col_li.map((row) => row.map(norm)),
      con_li.map((row) => row.map(norm)),
      idx_li.map((row) => row.map(norm))
    ]
  },
  listDiff = (label, fresh_li, upgraded_li) => {
    const fresh_set = new Set(fresh_li.map((row) => JSON.stringify(row))),
      up_set = new Set(upgraded_li.map((row) => JSON.stringify(row))),
      diff_li = []
    for (const item of fresh_set) {
      if (!up_set.has(item)) diff_li.push(label + ' missing in upgraded: ' + item)
    }
    for (const item of up_set) {
      if (!fresh_set.has(item)) diff_li.push(label + ' extra in upgraded: ' + item)
    }
    return diff_li
  },
  schemaDriftCheck = async (
    query,
    base_schema,
    schema_fresh,
    schema_upgraded,
    fresh_fn,
    upgrade_fn
  ) => {
    schemaAssert(base_schema)
    schemaAssert(schema_fresh)
    schemaAssert(schema_upgraded)
    await query('DROP SCHEMA IF EXISTS ' + identQuote(schema_fresh) + ' CASCADE')
    await query(
      'DROP SCHEMA IF EXISTS ' + identQuote(schema_upgraded) + ' CASCADE'
    )
    try {
      await fresh_fn(schema_fresh)
      await upgrade_fn(schema_upgraded)
      const [f_col, f_con, f_idx] = await snapshotLoad(
          query,
          schema_fresh,
          base_schema
        ),
        [u_col, u_con, u_idx] = await snapshotLoad(
          query,
          schema_upgraded,
          base_schema
        ),
        diff_li = [
          ...listDiff('column', f_col, u_col),
          ...listDiff('constraint', f_con, u_con),
          ...listDiff('index', f_idx, u_idx)
        ]
      if (diff_li.length)
        throw Error('Schema drift detected:\n' + diff_li.join('\n'))
      return []
    } finally {
      await query(
        'DROP SCHEMA IF EXISTS ' + identQuote(schema_fresh) + ' CASCADE'
      )
      await query(
        'DROP SCHEMA IF EXISTS ' + identQuote(schema_upgraded) + ' CASCADE'
      )
    }
  }

export default schemaDriftCheck
