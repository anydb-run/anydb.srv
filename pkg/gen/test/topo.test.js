import { expect, test } from 'bun:test'
import topoBuild, { TOPO_MOD_LI, TOPO_TABLE_LI } from '../topo.js'
import { SCOPE_BASE, SCOPE_TENANT } from '../sqlAst.js'

const makeMod = (name, dir, dep_li, table_li) => [
    name,
    name,
    dir,
    dep_li,
    false,
    [],
    table_li,
    [],
    []
  ],
  makeTable = (name, scope, fk_li) => [
    name,
    scope,
    '',
    fk_li,
    [],
    [],
    [],
    [],
    [],
    []
  ]

test('topoBuild resolves diamond dependencies once and orders foreign keys', () => {
  const map = new Map([
      ['/d', makeMod('device', '/d', [], [makeTable('device', SCOPE_TENANT, [])])],
      [
        '/e',
        makeMod('evt', '/e', ['/d'], [makeTable('evt', SCOPE_TENANT, ['device'])])
      ],
      [
        '/a',
        makeMod('auth', '/a', ['/e'], [makeTable('auth_user', SCOPE_TENANT, ['evt'])])
      ],
      [
        '/s',
        makeMod('site', '/s', ['/e'], [makeTable('site', SCOPE_BASE, [])])
      ],
      ['/n', makeMod('note', '/n', ['/a', '/s'], [makeTable('note', SCOPE_TENANT, ['auth_user', 'evt'])])]
    ]),
    res = topoBuild(map),
    mod_names = res[TOPO_MOD_LI].map((m) => m[0]),
    tbl_names = res[TOPO_TABLE_LI].map(([, t]) => t[0])
  expect(mod_names.indexOf('device')).toBeLessThan(mod_names.indexOf('evt'))
  expect(mod_names.indexOf('evt')).toBeLessThan(mod_names.indexOf('auth'))
  expect(mod_names.indexOf('evt')).toBeLessThan(mod_names.indexOf('site'))
  expect(mod_names.filter((n) => n === 'evt')).toHaveLength(1)
  expect(tbl_names.indexOf('device')).toBeLessThan(tbl_names.indexOf('evt'))
  expect(tbl_names.indexOf('evt')).toBeLessThan(tbl_names.indexOf('note'))
})

test('topoBuild rejects module cycles, table cycles, and base->tenant foreign keys', () => {
  const mod_cycle = new Map([
    ['/a', makeMod('a', '/a', ['/b'], [])],
    ['/b', makeMod('b', '/b', ['/a'], [])]
  ])
  expect(() => topoBuild(mod_cycle)).toThrow('Circular module dependency')

  const tbl_cycle = new Map([
    [
      '/m',
      makeMod('m', '/m', [], [
        makeTable('t1', SCOPE_TENANT, ['t2']),
        makeTable('t2', SCOPE_TENANT, ['t1'])
      ])
    ]
  ])
  expect(() => topoBuild(tbl_cycle)).toThrow('Circular table dependency')

  const bad_fk = new Map([
    [
      '/m',
      makeMod('m', '/m', [], [
        makeTable('site_bad', SCOPE_BASE, ['note']),
        makeTable('note', SCOPE_TENANT, [])
      ])
    ]
  ])
  expect(() => topoBuild(bad_fk)).toThrow('Invalid cross-scope foreign key')
})
