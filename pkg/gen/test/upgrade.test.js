import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import open from '@anydb.run/pg/sql'
import {
  BATCH_OPT_CONCURRENCY,
  schemaDrop,
  schemaSync,
  siteModInit,
  tenantUpgradeBatch
} from '../upgrade.js'
import schemaDriftCheck from '../driftCheck.js'
import { SCOPE_BASE, SCOPE_TENANT, sqlTemplateApply } from '../sqlAst.js'
import appGenerate from '../emit.js'

const PG_URL = process.env.GEN_TEST_PG_URL,
  pgTest = PG_URL ? test : test.skip

pgTest(
  'schemaSync, incremental module enable, rollback precision, batch rollout, and drift check on real PG',
  async () => {
    const openDb = () => open(PG_URL),
      base = 'gen_test_base'
    await using db = await openDb()
    const [query] = db
    await query('DROP SCHEMA IF EXISTS ' + base + ' CASCADE')
    await query('DROP SCHEMA IF EXISTS gen_s1 CASCADE')
    await query('DROP SCHEMA IF EXISTS gen_s2 CASCADE')

    try {
      const mod_map_v1 = new Map([
        [
          'device',
          [
            'device',
            [],
            [
              [
                'agent',
                SCOPE_BASE,
                'CREATE TABLE IF NOT EXISTS "__BASE_SCHEMA__"."agent" (id u64 PRIMARY KEY, val TEXT NOT NULL)',
                []
              ]
            ],
            [],
            null,
            [],
            [],
            1
          ]
        ],
        [
          'note',
          [
            'note',
            ['device'],
            [
              [
                'note',
                SCOPE_TENANT,
                'CREATE TABLE IF NOT EXISTS "__TENANT_SCHEMA__"."note" (id u64 PRIMARY KEY, title TEXT NOT NULL, agent_id u64 REFERENCES "__BASE_SCHEMA__"."agent"(id))',
                ['agent']
              ]
            ],
            [],
            null,
            [],
            [],
            1
          ]
        ],
        [
          'extra',
          [
            'extra',
            ['note'],
            [
              [
                'extra',
                SCOPE_TENANT,
                'CREATE TABLE IF NOT EXISTS "__TENANT_SCHEMA__"."extra" (id u64 PRIMARY KEY, note_id u64 NOT NULL REFERENCES "__TENANT_SCHEMA__"."note"(id))',
                ['note']
              ]
            ],
            [],
            null,
            [],
            [],
            1
          ]
        ]
      ])

      await siteModInit(query, base)
      await query(
        'CREATE TABLE "' + base + '".site (id u64 PRIMARY KEY, schema_name TEXT NOT NULL UNIQUE)'
      )

      // First sync base device table on site_id = 0, then note only on gen_s1 (site_id = 1).
      await schemaSync(query, base, base, ['device'], mod_map_v1, 1, 0n)
      await query('INSERT INTO "' + base + '".site VALUES (1::u64, $1)', ['gen_s1'])
      await schemaSync(query, 'gen_s1', base, ['note'], mod_map_v1, 2, 1n)
      const extra_check = await query("SELECT to_regclass('gen_s1.extra')::text")
      expect(extra_check[0][0]).toBeNull()

      // Incrementally enable extra on gen_s1.
      await query('INSERT INTO gen_s1.note (id, title) VALUES (10::u64, $1)', ['kept'])
      await schemaSync(query, 'gen_s1', base, ['note', 'extra'], mod_map_v1, 2, 1n)
      const [[kept_title]] = await query('SELECT title FROM gen_s1.note WHERE id = 10::u64')
      expect(kept_title).toBe('kept')
      const [[extra_reg]] = await query("SELECT to_regclass('gen_s1.extra')::text")
      expect(extra_reg).toBe('gen_s1.extra')

      // Setup gen_s2 (site_id = 2) with note at v1.
      await query('INSERT INTO "' + base + '".site VALUES (2::u64, $1)', ['gen_s2'])
      await schemaSync(query, 'gen_s2', base, ['note'], mod_map_v1, 2, 2n)

      const v2_sql =
          'ALTER TABLE "__TENANT_SCHEMA__"."note" ADD COLUMN pinned BOOLEAN NOT NULL DEFAULT false',
        v3_fail = async (q, schema) => {
          await q('ALTER TABLE "' + schema + '".note ADD COLUMN tag TEXT NOT NULL DEFAULT \'\'')
          throw Error('boom at v3')
        },
        mod_map_v3_fail = new Map([
          ['device', mod_map_v1.get('device')],
          [
            'note',
            [
              'note',
              ['device'],
              [
                [
                  'note',
                  SCOPE_TENANT,
                  'CREATE TABLE IF NOT EXISTS "__TENANT_SCHEMA__"."note" (id u64 PRIMARY KEY, title TEXT NOT NULL, agent_id u64 REFERENCES "__BASE_SCHEMA__"."agent"(id), pinned BOOLEAN NOT NULL DEFAULT false, tag TEXT NOT NULL DEFAULT \'\')',
                  ['agent']
                ]
              ],
              [],
              null,
              [],
              [
                [2, 'sql', v2_sql],
                [3, 'js', v3_fail]
              ],
              3
            ]
          ],
          ['extra', mod_map_v1.get('extra')]
        ])

      const [ok_li, skip_li, fail_li] = await tenantUpgradeBatch(openDb, base, mod_map_v3_fail, [
        [BATCH_OPT_CONCURRENCY, 2]
      ])
      expect(ok_li).toEqual([])
      expect(skip_li).toEqual([])
      expect(fail_li.length).toBe(2)
      expect(fail_li[0][0]).toMatch(/^gen_s[12]$/)
      expect(fail_li[0][1]).toBe('note')
      expect(fail_li[0][2]).toBe(2)
      expect(fail_li[0][3]).toBe(3)

      // Verify v2 committed and v3 rolled back on gen_s1.
      const [[ver_s1]] = await query(
        'SELECT version FROM "' + base + '".site_mod WHERE site_id = $1::u64 AND mod_name = $2',
        [1n, 'note']
      )
      expect(Number(ver_s1)).toBe(2)

      // Fix v3 and rerun batch -> resumes from v2 to v3 cleanly.
      const v3_ok = async (q, schema) => {
          await q('ALTER TABLE "' + schema + '".note ADD COLUMN tag TEXT NOT NULL DEFAULT \'\'')
        },
        mod_map_v3_ok = new Map([
          ['device', mod_map_v1.get('device')],
          [
            'note',
            [
              'note',
              ['device'],
              [
                [
                  'note',
                  SCOPE_TENANT,
                  'CREATE TABLE IF NOT EXISTS "__TENANT_SCHEMA__"."note" (id u64 PRIMARY KEY, title TEXT NOT NULL, agent_id u64 REFERENCES "__BASE_SCHEMA__"."agent"(id), pinned BOOLEAN NOT NULL DEFAULT false, tag TEXT NOT NULL DEFAULT \'\')',
                  ['agent']
                ]
              ],
              [],
              null,
              [],
              [
                [2, 'sql', v2_sql],
                [3, 'js', v3_ok]
              ],
              3
            ]
          ],
          ['extra', mod_map_v1.get('extra')]
        ])

      const [ok2, skip2, fail2] = await tenantUpgradeBatch(openDb, base, mod_map_v3_ok, [
        [BATCH_OPT_CONCURRENCY, 2]
      ])
      expect(fail2).toEqual([])
      expect(skip2).toEqual([])
      expect(ok2).toHaveLength(2)

      // Second run skips both already up-to-date sites.
      const [ok3, skip3, fail3] = await tenantUpgradeBatch(openDb, base, mod_map_v3_ok, [
        [BATCH_OPT_CONCURRENCY, 2]
      ])
      expect(ok3).toEqual([])
      expect(fail3).toEqual([])
      expect(skip3.sort()).toEqual(['gen_s1', 'gen_s2'])

      // Drift check: fresh DDL matches sequential 1->2->3 upgrade.
      await schemaDriftCheck(
        query,
        base,
        'gen_drift_fresh',
        'gen_drift_upg',
        async (schema) => {
          await query('CREATE SCHEMA ' + schema)
          await query(sqlTemplateApply(mod_map_v3_ok.get('note')[2][0][2], schema, base))
        },
        async (schema) => {
          await query('CREATE SCHEMA ' + schema)
          await query(sqlTemplateApply(mod_map_v1.get('note')[2][0][2], schema, base))
          await query(sqlTemplateApply(v2_sql, schema, base))
          await v3_ok(query, schema)
        }
      )

      // Drift check detects missing column.
      await expect(
        schemaDriftCheck(
          query,
          base,
          'gen_drift_fresh',
          'gen_drift_upg',
          async (schema) => {
            await query('CREATE SCHEMA ' + schema)
            await query(sqlTemplateApply(mod_map_v3_ok.get('note')[2][0][2], schema, base))
          },
          async (schema) => {
            await query('CREATE SCHEMA ' + schema)
            await query(sqlTemplateApply(mod_map_v1.get('note')[2][0][2], schema, base))
          }
        )
      ).rejects.toThrow('Schema drift detected')

      // Refuse downgrade when db version > code version.
      await expect(
        schemaSync(query, 'gen_s1', base, ['note'], mod_map_v1, 2, 1n)
      ).rejects.toThrow('Refusing downgrade')

      await schemaDrop(query, 'gen_s2', base, 2n)
      const [[gone]] = await query("SELECT to_regclass('gen_s2.note')::text")
      expect(gone).toBeNull()
      const [[left_cnt]] = await query(
        'SELECT count(*)::text FROM "' + base + '".site_mod WHERE site_id = $1::u64',
        [2n],
        [[0, Number]]
      )
      expect(left_cnt).toBe(0)
    } finally {
      await query('DROP SCHEMA IF EXISTS gen_s1 CASCADE')
      await query('DROP SCHEMA IF EXISTS gen_s2 CASCADE')
      await query('DROP SCHEMA IF EXISTS ' + base + ' CASCADE')
    }
  }
)

test('appGenerate emits tree-shakeable router without captcha or uid when unused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anydb-gen-'))
  try {
    mkdirSync(join(dir, 'mod/ping/route'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'tmp-app', type: 'module' }))
    writeFileSync(
      join(dir, 'mod.js'),
      "export const BASE = ['./mod/ping'], SELF = BASE, SITE = [], SITE_OPTION = []\n"
    )
    writeFileSync(join(dir, 'mod/ping/route/ping.js'), "export default (msg) => 'pong:' + msg\n")
    const [base_schema, mod_li, evt_li, file_li] = await appGenerate(dir)
    expect(base_schema).toBe('site')
    expect(mod_li).toHaveLength(1)
    expect(evt_li).toEqual([])
    const router_path = file_li.find((p) => p.endsWith('/router.js')),
      router_text = await Bun.file(router_path).text()
    expect(router_text).toContain('ROUTER_NEEDS_CAPTCHA = false')
    expect(router_text).toContain('ROUTER_NEEDS_UID = false')
    expect(router_text).toContain('ROUTER_NEEDS_DEVICE = false')
    expect(router_text).toContain('ROUTER_NEEDS_SITE_GATE = false')
    expect(router_text).not.toContain('captcha_consume')
    expect(router_text).not.toContain('uid_resolve')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
