import { expect, test } from 'bun:test'
import anydb from '@anydb.run/pg/anydb'
import local from '@anydb.run/pg/local'
import open from '@anydb.run/pg/sql'
import { schemaAssert, identQuote, schemaTable } from '@anydb.run/pg/schema'
import { U128, U128_MAX } from '@anydb.run/pg/u64'
import { PG_OPT_APPLICATION, PG_OPT_STARTUP } from '../pgOpt.js'
import { pgTargetOptResolve } from '../pgUrl.js'

const pg_url = process.env.ANYDB_PG_TEST_URL,
  MAX = '18446744073709551615',
  binding = (name_li, ...row_li) => {
    const raw = async (opt) => {
        const copy = row_li.map((row) => row.slice())
        return opt?.columnNames ? [name_li, ...copy] : copy
      },
      prepare = () => ({ raw })
    return { prepare }
  }

test('the AnyDB adapter binds parameters and returns array rows without .all()', async () => {
  const arg_li = [42, 18446744073709551615n],
    [query, end] = anydb({
      prepare: (sql) => {
        expect(sql).toBe('SELECT $1, $2::u64')
        return {
          bind: (...param_li) => {
            expect(param_li).toEqual([42, MAX])
            return { raw: async () => [param_li] }
          }
        }
      }
    })
  expect(await query('SELECT $1, $2::u64', arg_li)).toEqual([[42, MAX]])
  expect(arg_li[1]).toBe(18446744073709551615n)
  await end()
  await expect(query('SELECT 1')).rejects.toThrow('closed')
  expect(() => anydb('postgres://localhost')).toThrow('binding')
})

test('only declared u64 columns change type, including in nullable rows', async () => {
  const [query] = anydb(
    binding(
      ['id', 'code', 'serial'],
      ['0', '00123', '42'],
      ['9007199254740991', '123', MAX],
      [null, '0', null]
    )
  )
  expect(await query('SELECT id, code, serial FROM t', [], ['id', [2, BigInt]])).toEqual([
    [0, '00123', 42n],
    [Number.MAX_SAFE_INTEGER, '123', 18446744073709551615n],
    [null, '0', null]
  ])
  const [empty] = anydb(binding(['id']))
  expect(await empty('SELECT id FROM t', [], [0])).toEqual([])
})

test('overflow identifies the exact field and how to opt into BigInt', async () => {
  const [query] = anydb(binding(['id', 'counter'], ['1', '9007199254740993']))
  await expect(query('SELECT id, counter FROM t', [], ['counter'])).rejects.toThrow(
    'counter [1], configure ["counter", BigInt]'
  )
  expect(await query('SELECT id, counter FROM t', [], [0, ['counter', BigInt]])).toEqual([
    [1, 9007199254740993n]
  ])
  await expect(query('SELECT $1', [Number.MAX_SAFE_INTEGER + 1])).rejects.toThrow(
    'unsafe integer at $1'
  )
})

test('invalid u64 values, lost precision and ambiguous column names fail explicitly', async () => {
  for (const value of ['-1', '1.2', '1e2', '', '18446744073709551616', 2 ** 53]) {
    const [query] = anydb(binding(['id'], [value]))
    await expect(query('SELECT id FROM t', [], [['id', BigInt]])).rejects.toThrow('id [0]')
  }
  const [query] = anydb(binding(['id', 'id'], ['42', '123']))
  for (const field_li of [['id'], [0, 0], ['missing'], [2], [[0, String]]])
    await expect(query('SELECT a.id, b.id FROM t', [], field_li)).rejects.toThrow('field')
  expect(await query('SELECT a.id, b.id FROM t', [], [0, [1, BigInt]])).toEqual([[42, 123n]])
})

test('only explicit URL options reach PostgreSQL startup, decoded once', () => {
  const base = 'postgresql://alice@127.0.0.1:5432/app',
    enabled = base + '?options=-c%20anydb.foreign_key_checks%3Don',
    plain_opt_li = pgTargetOptResolve(base, []),
    empty_opt_li = pgTargetOptResolve(base + '?options=', []),
    enabled_opt_li = pgTargetOptResolve(enabled, []),
    obj_opt_li = pgTargetOptResolve(
      {
        connectionString: base + '?application_name=srv&options=-c+search_path%3Dapp%2520'
      },
      []
    )
  expect(new Map(plain_opt_li).get(PG_OPT_STARTUP)).toBeUndefined()
  expect(new Map(plain_opt_li).get(PG_OPT_APPLICATION)).toBeUndefined()
  expect(new Map(empty_opt_li).get(PG_OPT_STARTUP)).toBeUndefined()
  expect(new Map(enabled_opt_li).get(PG_OPT_STARTUP)).toBe('-c anydb.foreign_key_checks=on')
  expect(new Map(obj_opt_li).get(PG_OPT_APPLICATION)).toBe('srv')
  expect(new Map(obj_opt_li).get(PG_OPT_STARTUP)).toBe('-c search_path=app%20')
})

test('await using disposes AnyDB handle automatically', async () => {
  let leaked_query
  {
    await using db = anydb(binding(['id'], ['1']))
    const [query] = db
    leaked_query = query
    expect(await query('SELECT id FROM t', [], ['id'])).toEqual([[1]])
  }
  await expect(leaked_query('SELECT 1')).rejects.toThrow('closed')
})

if (pg_url) {
  test('URL startup options reach real PostgreSQL', async () => {
    const url_with_opts =
        pg_url +
        (pg_url.includes('?') ? '&' : '?') +
        'application_name=srv_test&options=-c%20search_path%3Dpublic',
      [query, end] = await open(url_with_opts)
    try {
      expect(
        await query("SELECT current_setting('application_name'), current_setting('search_path')")
      ).toEqual([['srv_test', 'public']])
    } finally {
      await end()
    }
  })

  test('local wire queries preserve arrays and recover after a server error', async () => {
    const [query, end] = await open(pg_url)
    try {
      expect(open).toBe(local)
      expect(await query('SELECT $1::text, $2::bytea', ['abc', new Uint8Array([1, 2])])).toEqual([
        ['abc', new Uint8Array([1, 2])]
      ])
      await expect(query('SELECT 1/0')).rejects.toThrow()
      expect(await query('SELECT 1')).toEqual([[1]])
    } finally {
      await end()
    }
    await expect(query('SELECT 1')).rejects.toThrow('closed')
  })

  test('await using disposes local wire handle automatically', async () => {
    let leaked_query
    {
      await using db = await open(pg_url)
      const [query] = db
      leaked_query = query
      expect(await query('SELECT $1::text, $2::bytea', ['ok', new Uint8Array([3])])).toEqual([
        ['ok', new Uint8Array([3])]
      ])
    }
    await expect(leaked_query('SELECT 1')).rejects.toThrow('closed')
  })
}

test('U128 decoding preserves full 128-bit precision and rejects overflow', async () => {
  const [query] = anydb(binding(['hash'], ['0'], [U128_MAX], [null]))
  expect(await query('SELECT hash::text FROM t', [], [['hash', U128]])).toEqual([
    [0n],
    [340282366920938463463374607431768211455n],
    [null]
  ])

  const [bad] = anydb(binding(['hash'], ['340282366920938463463374607431768211456']))
  await expect(bad('SELECT hash::text FROM t', [], [['hash', U128]])).rejects.toThrow(
    'invalid u128 at hash [0]'
  )
})

test('schemaAssert and quoting helpers guard dynamic schema identifiers', () => {
  for (const ok of ['public', 'site_42', 'srv_base', 'a', 'z' + '0'.repeat(62)])
    expect(schemaAssert(ok)).toBe(ok)
  for (const bad of [
    '',
    'Public',
    'site-1',
    '1site',
    'pg_catalog',
    'pg_temp',
    'a"b',
    'a; DROP TABLE x',
    'a'.repeat(64),
    null,
    42
  ])
    expect(() => schemaAssert(bad)).toThrow('invalid schema name')
  expect(identQuote('a"b')).toBe('"a""b"')
  expect(schemaTable('site_42', 'evt')).toBe('"site_42"."evt"')
})
