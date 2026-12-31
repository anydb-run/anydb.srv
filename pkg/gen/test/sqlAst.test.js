import { expect, test } from 'bun:test'
import {
  BASE_MARK,
  DDL_FK_LI,
  DDL_IDX_LI,
  DDL_SEQ_LI,
  DDL_TABLE,
  FN_NAME,
  FN_PARAM_LI,
  FN_RET_COL_LI,
  FN_RET_KIND,
  FN_WRITE_LI,
  RET_TABLE,
  SCOPE_BASE,
  SCOPE_TENANT,
  TENANT_MARK,
  ddlAnalyze,
  fnAnalyze,
  sqlSchemaRewrite,
  sqlTemplateApply
} from '../sqlAst.js'

test('ddlAnalyze extracts table, foreign keys, sequences, and indexes with u64/u128 types', async () => {
  const sql = `
    CREATE SEQUENCE IF NOT EXISTS device_env_id_seq AS BIGINT;
    CREATE TABLE IF NOT EXISTS device_env (
      env_hash u128 NOT NULL,
      id u64 NOT NULL DEFAULT (nextval('device_env_id_seq')::u64) PRIMARY KEY,
      device_id u64 NOT NULL REFERENCES device(id),
      agent_id u64 NOT NULL REFERENCES agent(id)
    );
    CREATE INDEX IF NOT EXISTS device_env_device_idx ON device_env (device_id, id DESC);
  `,
    meta = await ddlAnalyze(sql)
  expect(meta[DDL_TABLE]).toBe('device_env')
  expect(meta[DDL_FK_LI]).toEqual(['device', 'agent'])
  expect(meta[DDL_SEQ_LI]).toEqual(['device_env_id_seq'])
  expect(meta[DDL_IDX_LI]).toEqual(['device_env_device_idx'])
})

test('fnAnalyze detects parameters, return table columns, and write targets', async () => {
  const sql = `
    CREATE OR REPLACE FUNCTION note_add_op(p_evt_id u64, p_title TEXT)
    RETURNS TABLE(id u64, title TEXT)
    LANGUAGE sql
    AS $$
      INSERT INTO note (evt_id, title) VALUES (p_evt_id, p_title)
      RETURNING id, title;
    $$;
  `,
    meta = await fnAnalyze(sql)
  expect(meta[FN_NAME]).toBe('note_add_op')
  expect(meta[FN_PARAM_LI]).toEqual([
    ['p_evt_id', 'u64'],
    ['p_title', 'text']
  ])
  expect(meta[FN_RET_KIND]).toBe(RET_TABLE)
  expect(meta[FN_RET_COL_LI]).toEqual([
    ['id', 'u64'],
    ['title', 'text']
  ])
  expect(meta[FN_WRITE_LI]).toEqual(['note'])
})

test('sqlSchemaRewrite qualifies base and tenant tables and sets function search_path', async () => {
  const scope_map = new Map([
      ['agent', SCOPE_BASE],
      ['device', SCOPE_TENANT],
      ['device_env', SCOPE_TENANT]
    ]),
    ddl = `
      CREATE TABLE IF NOT EXISTS device_env (
        id u64 PRIMARY KEY,
        device_id u64 NOT NULL REFERENCES device(id),
        agent_id u64 NOT NULL REFERENCES agent(id)
      );
      CREATE OR REPLACE FUNCTION device_env_get(p_id u64)
      RETURNS u64 LANGUAGE sql AS $$
        SELECT agent_id FROM device_env WHERE id = p_id;
      $$;
    `,
    tpl = await sqlSchemaRewrite(ddl, scope_map)
  expect(tpl).toContain('"' + TENANT_MARK + '".device_env')
  expect(tpl).toContain('"' + TENANT_MARK + '".device')
  expect(tpl).toContain('"' + BASE_MARK + '".agent')
  expect(tpl).toContain('SET search_path')
  const applied = sqlTemplateApply(tpl, 'site_1', 'srv_base')
  expect(applied).toContain('"site_1".device_env')
  expect(applied).toContain('"srv_base".agent')
  expect(applied).not.toContain(TENANT_MARK)
  expect(applied).not.toContain(BASE_MARK)
})
