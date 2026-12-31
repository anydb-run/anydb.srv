// Multi-account device session management backed by PostgreSQL functions.
import { schemaTable } from '@anydb.run/pg/schema'
import { evtRecord } from '../../evt/src/log.js'
import { ACCEPTED, CURRENT, EXITED, REJECTED, SIGNIN } from './const.js'

export const uidResolve = async (query, schema, device_id) => {
    const [[uid]] = await query(
      'SELECT ' + schemaTable(schema, 'auth_session_uid') + '($1::u64)::text AS uid',
      [device_id],
      [['uid', BigInt]]
    )
    return uid
  },
  sessionList = async (query, schema, device_id) => {
    const row_li = await query(
      'SELECT uid::text AS uid, name, ts::text AS ts, via, account FROM ' +
        schemaTable(schema, 'auth_session_list') +
        '($1::u64)',
      [device_id],
      [
        ['uid', BigInt],
        ['ts', BigInt]
      ]
    )
    let first_active = true
    return row_li.map(([uid, name, ts, via, account]) => {
      let state = EXITED
      if (ts > 0n) {
        state = first_active ? CURRENT : SIGNIN
        first_active = false
      }
      const row = [String(uid), name, state, Number(via)]
      if (account) row.push(account)
      return row
    })
  },
  sessionEnter = async (query, schema, device_id, env_id, uid, via) => {
    const evt_id = await evtRecord(query, schema, 'auth.auth_session.enter', uid, env_id, { via }),
      [[name]] = await query(
        'SELECT ' +
          schemaTable(schema, 'auth_session_enter') +
          '($1::u64, $2::u64, $3::u8, $4::u64, $5::u64)',
        [device_id, uid, via, BigInt(Date.now()), evt_id]
      )
    return [String(uid), name]
  },
  sessionSelect = async (query, schema, device_id, env_id, target_uid) => {
    const evt_id = await evtRecord(query, schema, 'auth.auth_session.select', target_uid, env_id),
      [[name]] = await query(
        'SELECT ' +
          schemaTable(schema, 'auth_session_select') +
          '($1::u64, $2::u64, $3::u64, $4::u64)',
        [device_id, target_uid, BigInt(Date.now()), evt_id]
      )
    return name === null ? REJECTED : [String(target_uid), name]
  },
  sessionExit = async (query, schema, device_id, env_id, target_uid) => {
    const evt_id = await evtRecord(query, schema, 'auth.auth_session.exit', target_uid, env_id),
      [[ok]] = await query(
        'SELECT ' + schemaTable(schema, 'auth_session_exit') + '($1::u64, $2::u64, $3::u64)',
        [device_id, target_uid, evt_id]
      )
    return ok ? ACCEPTED : REJECTED
  },
  sessionExitAll = async (query, schema, device_id, env_id) => {
    const evt_id = await evtRecord(query, schema, 'auth.auth_session.exit_all', 0, env_id)
    await query('SELECT ' + schemaTable(schema, 'auth_session_exit_all') + '($1::u64, $2::u64)', [
      device_id,
      evt_id
    ])
    return ACCEPTED
  },
  sessionForget = async (query, schema, device_id, target_uid) => {
    await query(
      'DELETE FROM ' +
        schemaTable(schema, 'auth_session') +
        ' WHERE device_id = $1::u64 AND uid = $2::u64 AND ts = 0::u64',
      [device_id, target_uid]
    )
    return ACCEPTED
  }
