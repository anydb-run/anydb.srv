import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import open from '@anydb.run/pg/sql'
import pgOpen from '../envLocal.js'
import { PG_OPT_CA } from '../pgOpt.js'
import { ERR_PG } from '../pgErr.js'
import tagCreate from '../tag.js'

const pg_url = process.env.ANYDB_PG_TEST_URL,
  pg_ca_path = process.env.ANYDB_PG_TEST_CA

if (pg_url) {
  describe('real PostgreSQL integration', () => {
    test('array query preserves decimal IDs and ordinary text across a wire round trip', async () => {
      await using db = await open(pg_url)
      const [query] = db,
        sql = 'SELECT $1::numeric(20,0)::text AS id, $2::text AS code',
        max = 18446744073709551615n
      expect(await query(sql, [42, '0003'], ['id'])).toEqual([[42, '0003']])
      await expect(query(sql, [max, '0'], [0])).rejects.toThrow('id [0]')
      expect(await query(sql, [max, '1'], [['id', BigInt]])).toEqual([[max, '1']])
    })

    test('SCRAM auth, parameterized types, batch rollback, transaction, and errors', async () => {
      await using db = await pgOpen(pg_url)
      await db.exec(
        'DROP TABLE IF EXISTS real_pg_test; CREATE TABLE real_pg_test (id int4 PRIMARY KEY, v text, bin bytea)'
      )
      const ins = await db
        .prepare('INSERT INTO real_pg_test (id, v, bin) VALUES ($1, $2, $3)')
        .bind(1, 'hello', new Uint8Array([0, 1, 255]))
        .run()
      expect(ins.meta.changes).toBe(1)

      const row_res = await db
        .prepare('SELECT id, v, bin FROM real_pg_test WHERE id = $1')
        .bind(1)
        .all()
      expect(row_res.results[0].id).toBe(1)
      expect(row_res.results[0].v).toBe('hello')
      expect(row_res.results[0].bin).toEqual(new Uint8Array([0, 1, 255]))
      expect(await db.prepare('SELECT v FROM real_pg_test WHERE id = $1').bind(1).first('v')).toBe(
        'hello'
      )
      expect(
        await db
          .prepare('SELECT id, v FROM real_pg_test WHERE id = $1')
          .bind(1)
          .raw({ columnNames: true })
      ).toEqual([
        ['id', 'v'],
        [1, 'hello']
      ])

      const type_res = await db
        .prepare(
          'SELECT $1::bool AS b, $2::int2 AS i2, $3::int4 AS i4, $4::int8 AS i8, $5::float8 AS f8, $6::numeric AS num, $7::jsonb AS js, $8::uuid AS uid, $9::bytea AS bin, NULL::text AS nil, $10::text AS txt, $11::date AS dt, $12::timestamptz AS ts'
        )
        .bind(
          true,
          12,
          345,
          9007199254740993n,
          1.5,
          '12.34',
          '{"a":1}',
          '123e4567-e89b-12d3-a456-426614174000',
          new Uint8Array([0, 1, 255]),
          'hello',
          '2026-01-02',
          new Date('2026-01-02T03:04:05.000Z')
        )
        .all()
      expect(type_res.results[0].b).toBe(true)
      expect(type_res.results[0].i2).toBe(12)
      expect(type_res.results[0].i4).toBe(345)
      expect(type_res.results[0].i8).toBe('9007199254740993')
      expect(type_res.results[0].f8).toBe(1.5)
      expect(type_res.results[0].num).toBe('12.34')
      expect(type_res.results[0].js).toEqual({ a: 1 })
      expect(type_res.results[0].uid).toBe('123e4567-e89b-12d3-a456-426614174000')
      expect(type_res.results[0].bin).toEqual(new Uint8Array([0, 1, 255]))
      expect(type_res.results[0].nil).toBe(null)
      expect(type_res.results[0].txt).toBe('hello')
      expect(type_res.results[0].dt).toBe('2026-01-02')
      expect(type_res.results[0].ts).toContain('2026-01-02 03:04:05')

      const batch = await db.batch([
        db.prepare('UPDATE real_pg_test SET v = $1 WHERE id = $2').bind('batch', 1),
        db.prepare('SELECT v FROM real_pg_test WHERE id = $1').bind(1)
      ])
      expect(batch[0].meta.changes).toBe(1)
      expect(batch[1].results[0].v).toBe('batch')

      await expect(
        db.batch([
          db.prepare('UPDATE real_pg_test SET v = $1 WHERE id = $2').bind('rolled', 1),
          db.prepare('INSERT INTO real_pg_test (id, v) VALUES ($1, $2)').bind(1, 'dup')
        ])
      ).rejects.toMatchObject({ code: ERR_PG, sqlState: '23505' })
      expect(await db.prepare('SELECT v FROM real_pg_test WHERE id = $1').bind(1).first('v')).toBe(
        'batch'
      )

      const tx = await db.begin(async (tx_db) => {
        await tx_db.prepare('UPDATE real_pg_test SET v = $1 WHERE id = $2').bind('tx', 1).run()
        return await tx_db.prepare('SELECT v FROM real_pg_test WHERE id = $1').bind(1).first('v')
      })
      expect(tx).toBe('tx')
      await expect(
        db.begin(async (tx_db) => {
          await tx_db
            .prepare('UPDATE real_pg_test SET v = $1 WHERE id = $2')
            .bind('rollback', 1)
            .run()
          throw new Error('rollback me')
        })
      ).rejects.toThrow('rollback me')
      expect(await db.prepare('SELECT v FROM real_pg_test WHERE id = $1').bind(1).first('v')).toBe(
        'tx'
      )

      const tag = tagCreate(db),
        tag_res = await tag`SELECT ${'tagged'}::text AS echo`
      expect(tag_res.results[0].echo).toBe('tagged')
    })

    test('real PostgreSQL STARTTLS verifies CA and encrypts the session', async () => {
      if (!pg_ca_path) return
      await using db = await pgOpen(pg_url.replace(/sslmode=[^&]+/, 'sslmode=require'), [
        [PG_OPT_CA, readFileSync(pg_ca_path, 'utf8')]
      ])
      const res = await db.prepare('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()').all()
      expect(res.results[0].ssl).toBe(true)
    })

    test('pgEnv resolves binding connection string', async () => {
      const { pgEnv } = await import('../envLocal.js')
      await using db = await pgEnv({ PG: pg_url }, 'PG')
      const res = await db.prepare('SELECT 1 AS one').all()
      expect(res.results[0].one).toBe(1)
      const h16 = new Uint8Array(16).fill(0x12),
        h32 = new Uint8Array(32).fill(0x34),
        hres = await db
          .prepare('SELECT $1::hash16::bytea AS h16, $2::hash32::bytea AS h32')
          .bind(h16, h32)
          .all()
      expect(hres.results[0].h16).toEqual(h16)
      expect(hres.results[0].h32).toEqual(h32)
    })
  })
}
