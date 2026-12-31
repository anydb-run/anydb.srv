import { expect, test } from 'bun:test'
import { auditCheck, auditCmdEmit, EVT_NAME, EVT_SQL } from '../auditGen.js'
import { evtIdDevEmit, evtIdProdEmit } from '../evtIdGen.js'
import { fnAnalyze, SCOPE_BASE, SCOPE_TENANT } from '../sqlAst.js'

test('auditCheck rejects direct writes in api/ and missing p_evt_id in op/', async () => {
  const bad_api = await fnAnalyze(
      "CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$ INSERT INTO note (title) VALUES ('x'); $$;"
    ),
    mod_bad_api = [
      [
        'note',
        'note',
        '/note',
        [],
        false,
        [],
        [['note', SCOPE_TENANT, '', [], [], [], [], [], [['f', '/note/api/f.sql', '...', bad_api]]]],
        [],
        []
      ]
    ]
  expect(() => auditCheck(mod_bad_api)).toThrow('Direct write to audited table note')

  const bypass_api = await fnAnalyze(
      "CREATE FUNCTION c() RETURNS void LANGUAGE sql AS $$ DELETE FROM captcha_token; $$;"
    ),
    mod_ok_bypass = [
      [
        'captcha',
        'captcha',
        '/captcha',
        [],
        false,
        [],
        [['captcha_token', SCOPE_TENANT, '', [], [], [], [], [], [['c', '/captcha/api/c.sql', '...', bypass_api]]]],
        [],
        []
      ]
    ]
  expect(() => auditCheck(mod_ok_bypass)).not.toThrow()

  const bad_op = await fnAnalyze(
      'CREATE FUNCTION note_add_op(p_title TEXT) RETURNS void LANGUAGE sql AS $$ INSERT INTO note (title) VALUES (p_title); $$;'
    ),
    mod_bad_op = [
      [
        'note',
        'note',
        '/note',
        [],
        false,
        [],
        [['note', SCOPE_TENANT, '', [], [], [], [['add', '/note/op/add.sql', '...', bad_op]], [], []]],
        [],
        []
      ]
    ]
  expect(() => auditCheck(mod_bad_op)).toThrow('must accept p_evt_id u64')
})

test('auditCmdEmit generates view and INSTEAD OF INSERT trigger calling evt then op', async () => {
  const op_meta = await fnAnalyze(
      'CREATE FUNCTION note_add_op(p_evt_id u64, p_title TEXT) RETURNS void LANGUAGE sql AS $$ INSERT INTO note (evt_id, title) VALUES (p_evt_id, p_title); $$;'
    ),
    scope_map = new Map([
      ['evt', SCOPE_TENANT],
      ['note', SCOPE_TENANT],
      ['evt_kind', SCOPE_BASE]
    ]),
    cmd = auditCmdEmit('note', 'note', ['add', '/note/op/add.sql', '...', op_meta], scope_map)
  expect(cmd[EVT_NAME]).toBe('note.note.add')
  expect(cmd[EVT_SQL]).toContain('INSTEAD OF INSERT')
  expect(cmd[EVT_SQL]).toContain('RETURNING id INTO v_evt_id')
  expect(cmd[EVT_SQL]).toContain('note_add_op"(v_evt_id, NEW.p_title)')
})

test('evtIdDevEmit queries live DB on import and evtIdProdEmit emits pure static constants', async () => {
  const dev_code = evtIdDevEmit('srv_base', ['note.note.add'])
  expect(dev_code).toContain("import open from '@anydb.run/pg/sql'")
  expect(dev_code).toContain('evt_kind')

  const fake_query = async (_sql, [name]) => [[name === 'a.b.c' ? 7 : 12]],
    prod_code = await evtIdProdEmit(fake_query, 'srv_base', ['z.y.x', 'a.b.c'])
  expect(prod_code).toContain('EVT_A_B_C = 7')
  expect(prod_code).toContain('EVT_Z_Y_X = 12')
  expect(prod_code).not.toContain('evt_kind')
  expect(prod_code).not.toContain('import ')
})
