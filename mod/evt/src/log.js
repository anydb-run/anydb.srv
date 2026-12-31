// Core event dictionary lookup, append helper, and paginated log queries via PG functions.
import { schemaTable } from '@anydb.run/pg/schema'

export const EVT_OPT_UID = 0,
  EVT_OPT_KIND_ID = 1,
  EVT_OPT_BEFORE_ID = 2,
  EVT_OPT_LIMIT = 3

const EVT_DEF = [null, null, null, 50]

export const evtKindId = async (query, base_schema, name) => {
    const [[id]] = await query(
      'SELECT ' + schemaTable(base_schema, 'evt_kind_id') + '($1)::text AS id',
      [name],
      [['id', Number]]
    )
    return id
  },
  evtRecord = async (query, schema, kind_or_name, uid, env_id, val = {}, op_id = 0) => {
    const fn = typeof kind_or_name === 'string' ? 'evt_add' : 'evt_add_id',
      cast = typeof kind_or_name === 'string' ? '$1' : '$1::u64',
      [[id]] = await query(
        'SELECT ' +
          schemaTable(schema, fn) +
          '(' +
          cast +
          ', $2::u64, $3::u64, $4::u64, $5::jsonb)::text AS id',
        [kind_or_name, uid ?? 0, op_id ?? 0, env_id ?? null, JSON.stringify(val)],
        [['id', BigInt]]
      )
    return id
  },
  evtList = (query, schema, opt_li) => {
    let cfg = EVT_DEF
    if (opt_li?.length) {
      cfg = EVT_DEF.slice()
      for (const [k, v] of opt_li) cfg[k] = v
    }
    const [uid, kind_id, before_id, raw_limit] = cfg,
      limit = Math.min(200, Math.max(1, Number(raw_limit)))
    return query(
      'SELECT id::text AS id, kind, uid::text AS uid, op_id::text AS op_id, ts::text AS ts, val, ip, agent FROM ' +
        schemaTable(schema, 'evt_list') +
        '($1::u64, $2::u64, $3::u64, $4::int)',
      [uid, kind_id, before_id, limit],
      [
        ['id', BigInt],
        ['uid', BigInt],
        ['op_id', BigInt],
        ['ts', BigInt]
      ]
    )
  }
