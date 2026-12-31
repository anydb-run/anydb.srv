// External PostgreSQL group and login role management for tenant schemas.
import { randomBytes } from 'node:crypto'
import { identQuote, schemaAssert, schemaTable } from '@anydb.run/pg/schema'
import { evtRecord } from '../../evt/src/log.js'

const passwordNew = () => randomBytes(24).toString('hex'),
  groupName = (schema, write) => schema + (write ? '_rw' : '_ro'),
  roleVerify = async (query, base_schema, site_id, role_name) => {
    const tbl = schemaTable(base_schema, 'site_login'),
      [row] = await query(
        'SELECT l.role_oid::text, r.oid::text FROM ' +
          tbl +
          ' l LEFT JOIN pg_catalog.pg_roles r ON r.rolname = l.name ' +
          'WHERE l.site_id = $1::u64 AND l.name = $2',
        [site_id, role_name]
      )
    if (!row) throw Error('Login role not found')
    if (row[0] !== row[1]) throw Error('Database role OID changed')
    return row[0]
  }

export const siteGroupInit = async (query, schema, base_schema) => {
    schemaAssert(schema)
    schemaAssert(base_schema)
    const sq = identQuote(schema),
      bq = identQuote(base_schema)
    for (const write of [false, true]) {
      const role = groupName(schema, write),
        rq = identQuote(role),
        rights = write ? 'SELECT, INSERT, UPDATE, DELETE' : 'SELECT'
      await query('CREATE ROLE ' + rq + ' NOLOGIN')
      await query('GRANT USAGE ON SCHEMA ' + sq + ' TO ' + rq)
      await query('GRANT ' + rights + ' ON ALL TABLES IN SCHEMA ' + sq + ' TO ' + rq)
      await query(
        'ALTER DEFAULT PRIVILEGES IN SCHEMA ' + sq + ' GRANT ' + rights + ' ON TABLES TO ' + rq
      )
      if (write) {
        await query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ' + sq + ' TO ' + rq)
        await query(
          'ALTER DEFAULT PRIVILEGES IN SCHEMA ' + sq + ' GRANT USAGE, SELECT ON SEQUENCES TO ' + rq
        )
      }
      if (schema !== base_schema) {
        await query('GRANT USAGE ON SCHEMA ' + bq + ' TO ' + rq)
        await query('GRANT SELECT ON ' + schemaTable(base_schema, 'evt_kind') + ' TO ' + rq)
        await query('GRANT SELECT ON ' + schemaTable(base_schema, 'agent') + ' TO ' + rq)
      }
    }
  },
  siteRoleCreate = async (
    query,
    base_schema,
    db_name,
    site_id,
    schema,
    owner_id,
    env_id,
    write
  ) => {
    schemaAssert(schema)
    const id = randomBytes(8).readBigUInt64BE().toString(),
      role = schema + '_u_' + id,
      rq = identQuote(role),
      dq = identQuote(db_name),
      password = passwordNew()
    await query('CREATE ROLE ' + rq + " LOGIN INHERIT PASSWORD '" + password + "'")
    await query('GRANT CONNECT ON DATABASE ' + dq + ' TO ' + rq)
    await query('GRANT ' + identQuote(groupName(schema, write)) + ' TO ' + rq)
    await query(
      'ALTER ROLE ' +
        rq +
        ' IN DATABASE ' +
        dq +
        ' SET search_path TO ' +
        identQuote(schema) +
        ', ' +
        identQuote(base_schema) +
        ', public'
    )
    const [[oid]] = await query('SELECT oid::text FROM pg_catalog.pg_roles WHERE rolname = $1', [
        role
      ]),
      evt_id = await evtRecord(query, base_schema, 'site.site_login.create', owner_id, env_id, {
        site_id: String(site_id),
        role,
        write
      })
    await query(
      'INSERT INTO ' +
        schemaTable(base_schema, 'site_login') +
        ' (id, site_id, name, role_oid, evt_id) VALUES ($1::u64, $2::u64, $3, $4::oid, $5::u64)',
      [id, site_id, role, oid, evt_id]
    )
    return [role, password]
  },
  siteRoleReset = async (query, base_schema, site_id, owner_id, env_id, role_name) => {
    const oid = await roleVerify(query, base_schema, site_id, role_name),
      password = passwordNew()
    await query('ALTER ROLE ' + identQuote(role_name) + " PASSWORD '" + password + "'")
    await evtRecord(query, base_schema, 'site.site_login.reset', owner_id, env_id, {
      site_id: String(site_id),
      role: role_name
    })
    await query(
      'SELECT pg_terminate_backend(pid) FROM pg_catalog.pg_stat_activity WHERE usesysid = $1::oid',
      [oid]
    )
    return [role_name, password]
  },
  siteRoleRevoke = async (query, base_schema, db_name, site_id, owner_id, env_id, role_name) => {
    const oid = await roleVerify(query, base_schema, site_id, role_name),
      rq = identQuote(role_name)
    await query(
      'SELECT pg_terminate_backend(pid) FROM pg_catalog.pg_stat_activity WHERE usesysid = $1::oid',
      [oid]
    )
    await query('REVOKE CONNECT ON DATABASE ' + identQuote(db_name) + ' FROM ' + rq)
    await query('DROP ROLE ' + rq)
    await query(
      'DELETE FROM ' +
        schemaTable(base_schema, 'site_login') +
        ' WHERE site_id = $1::u64 AND name = $2',
      [site_id, role_name]
    )
    await evtRecord(query, base_schema, 'site.site_login.revoke', owner_id, env_id, {
      site_id: String(site_id),
      role: role_name
    })
  }
