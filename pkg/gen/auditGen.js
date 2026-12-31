// Static audit compliance checks, command view/trigger emitter, and JS wrapper emitter.
import {
  FN_NAME,
  FN_PARAM_LI,
  FN_RET_COL_LI,
  FN_RET_KIND,
  FN_WRITE_LI,
  RET_ROW,
  RET_TABLE,
  RET_VOID,
  BASE_MARK,
  TENANT_MARK,
  SCOPE_BASE
} from './sqlAst.js'
import {
  MOD_EXTRA_API_LI,
  MOD_TABLE_LI,
  SQL_FILE_META,
  SQL_FILE_NAME,
  SQL_FILE_PATH,
  TBL_API_LI,
  TBL_NAME,
  TBL_OP_LI
} from './scan.js'

export const AUDIT_BYPASS_SET = new Set([
    'table_upgrade',
    'table_upgrade_history',
    'agent',
    'device',
    'device_env',
    'evt_kind',
    'evt',
    'captcha_issue',
    'captcha_token',
    'auth_code'
  ]),
  EVT_VIEW = 0,
  EVT_NAME = 1,
  EVT_CONST = 2,
  EVT_SQL = 3,
  evtConstName = (evt_name) =>
    'EVT_' + evt_name.replaceAll('.', '_').replaceAll('-', '_').toUpperCase(),
  evtNameOf = (mod_name, table_name, action_name) =>
    mod_name + '.' + table_name + '.' + action_name,
  auditCheck = (mod_order_li) => {
    const error_li = []
    for (const mod of mod_order_li) {
      for (const tbl of mod[MOD_TABLE_LI]) {
        const tname = tbl[TBL_NAME]
        for (const api_file of tbl[TBL_API_LI]) {
          const write_li = api_file[SQL_FILE_META]?.[FN_WRITE_LI] ?? []
          for (const target of write_li) {
            if (!AUDIT_BYPASS_SET.has(target))
              error_li.push(
                'Direct write to audited table ' +
                  target +
                  ' inside api file ' +
                  api_file[SQL_FILE_PATH]
              )
          }
        }
        for (const op_file of tbl[TBL_OP_LI]) {
          const meta = op_file[SQL_FILE_META],
            param_li = meta?.[FN_PARAM_LI] ?? [],
            write_li = meta?.[FN_WRITE_LI] ?? [],
            needs_evt = write_li.some((target) => !AUDIT_BYPASS_SET.has(target))
          if (needs_evt) {
            const has_evt_id = param_li.some(
              ([pname]) => pname === 'p_evt_id' || pname === 'evt_id'
            )
            if (!has_evt_id)
              error_li.push(
                'op function ' +
                  (meta?.[FN_NAME] ?? op_file[SQL_FILE_NAME]) +
                  ' writing ' +
                  tname +
                  ' must accept p_evt_id u64 in ' +
                  op_file[SQL_FILE_PATH]
              )
          }
        }
      }
      for (const api_file of mod[MOD_EXTRA_API_LI]) {
        const write_li = api_file[SQL_FILE_META]?.[FN_WRITE_LI] ?? []
        for (const target of write_li) {
          if (!AUDIT_BYPASS_SET.has(target))
            error_li.push(
              'Direct write to audited table ' +
                target +
                ' inside module api file ' +
                api_file[SQL_FILE_PATH]
            )
        }
      }
    }
    if (error_li.length) throw Error(error_li.join('\n'))
  },
  // Build an audit command view + INSTEAD OF INSERT trigger for each audited op SQL file.
  auditCmdEmit = (mod_name, table_name, op_file, obj_scope_map) => {
    const meta = op_file[SQL_FILE_META],
      write_li = meta?.[FN_WRITE_LI] ?? []
    if (!write_li.some((target) => !AUDIT_BYPASS_SET.has(target))) return null
    const action = op_file[SQL_FILE_NAME],
      evt_name = evtNameOf(mod_name, table_name, action),
      evt_const = evtConstName(evt_name),
      view_name = 'evt_cmd_' + mod_name + '_' + table_name + '_' + action,
      fn_name = meta[FN_NAME],
      trg_fn_name = view_name + '_fn',
      op_params = meta[FN_PARAM_LI],
      biz_params = op_params.filter(
        ([pname]) => pname !== 'p_evt_id' && pname !== 'evt_id'
      ),
      SECRET_PARAM_RE = /pass|pwd|secret|hash|token/i,
      view_cols = [
        'kind_id u64',
        'uid u64',
        'op_id u64',
        'env_id u64',
        ...biz_params.map(([pname, ptype]) => pname + ' ' + ptype)
      ],
      json_pairs = biz_params
        .filter(([pname]) => !SECRET_PARAM_RE.test(pname))
        .map(([pname]) => "'" + pname + "', NEW." + pname)
        .join(', '),
      call_args = op_params
        .map(([pname]) =>
          pname === 'p_evt_id' || pname === 'evt_id'
            ? 'v_evt_id'
            : 'NEW.' + pname
        )
        .join(', '),
      target_mark =
        obj_scope_map.get(table_name) === SCOPE_BASE ? BASE_MARK : TENANT_MARK,
      evt_mark =
        obj_scope_map.get('evt') === SCOPE_BASE ? BASE_MARK : TENANT_MARK,
      sql =
        'CREATE OR REPLACE VIEW "' +
        target_mark +
        '"."' +
        view_name +
        '" AS SELECT ' +
        view_cols
          .map((col) => {
            const sp = col.indexOf(' '),
              cname = col.slice(0, sp),
              ctype = col.slice(sp + 1)
            return 'NULL::' + ctype + ' AS ' + cname
          })
          .join(', ') +
        ' WHERE false;\n' +
        'CREATE OR REPLACE FUNCTION "' +
        target_mark +
        '"."' +
        trg_fn_name +
        '"() RETURNS trigger LANGUAGE plpgsql SET search_path = "' +
        TENANT_MARK +
        '", "' +
        BASE_MARK +
        '", public, pg_catalog AS $$\n' +
        'DECLARE v_evt_id u64;\n' +
        'BEGIN\n' +
        '  INSERT INTO "' +
        evt_mark +
        '"."evt" (kind_id, uid, op_id, env_id, val)\n' +
        '  VALUES (NEW.kind_id, COALESCE(NEW.uid, 0::u64), COALESCE(NEW.op_id, 0::u64), NEW.env_id, jsonb_build_object(' +
        json_pairs +
        '))\n' +
        '  RETURNING id INTO v_evt_id;\n' +
        '  PERFORM "' +
        target_mark +
        '"."' +
        fn_name +
        '"(' +
        call_args +
        ');\n' +
        '  RETURN NEW;\n' +
        'END;\n' +
        '$$;\n' +
        'DROP TRIGGER IF EXISTS "' +
        view_name +
        '_trigger" ON "' +
        target_mark +
        '"."' +
        view_name +
        '";\n' +
        'CREATE TRIGGER "' +
        view_name +
        '_trigger" INSTEAD OF INSERT ON "' +
        target_mark +
        '"."' +
        view_name +
        '" FOR EACH ROW EXECUTE FUNCTION "' +
        target_mark +
        '"."' +
        trg_fn_name +
        '"();\n'
    return [view_name, evt_name, evt_const, sql]
  },
  isU64Type = (ptype) => ptype === 'u64',
  isU128Type = (ptype) => ptype === 'u128',
  isHashType = (ptype) => ptype === 'hash16' || ptype === 'hash32',
  selectExprFor = (cname, ptype, idx) => {
    const label = cname || 'c' + idx
    if (isU64Type(ptype) || isU128Type(ptype)) return '"' + label + '"::text AS "' + label + '"'
    if (isHashType(ptype)) return '"' + label + '"::bytea AS "' + label + '"'
    return '"' + label + '"'
  },
  decodeSpecFor = (col_li) => {
    const out_li = []
    for (let i = 0; i < col_li.length; ++i) {
      const [cname, ptype] = col_li[i],
        label = cname || 'c' + i
      if (isU64Type(ptype)) out_li.push('[' + JSON.stringify(label) + ', BigInt]')
      else if (isU128Type(ptype))
        out_li.push('[' + JSON.stringify(label) + ', U128]')
    }
    return '[' + out_li.join(', ') + ']'
  },
  apiWrapperEmit = (mod_name, api_file_li, cmd_li) => {
    const line_li = [
      "// Generated by @anydb.run/gen. Do not edit.",
      "import { schemaTable } from '@anydb.run/pg/schema'",
      "import { U128 } from '@anydb.run/pg/u64'"
    ]
    const export_li = []
    for (const api_file of api_file_li) {
      const meta = api_file[SQL_FILE_META]
      if (!meta) continue
      const fn_name = meta[FN_NAME],
        param_li = meta[FN_PARAM_LI],
        ret_kind = meta[FN_RET_KIND],
        ret_col_li = meta[FN_RET_COL_LI],
        arg_li = param_li.map(([,], idx) => 'p' + idx),
        placeholders = param_li
          .map(([, ptype], idx) => '$' + (idx + 1) + (ptype ? '::' + ptype : ''))
          .join(', '),
        decode_expr = decodeSpecFor(ret_col_li),
        select_list =
          ret_kind === RET_TABLE || ret_kind === RET_ROW
            ? ret_col_li
                .map(([cname, ptype], idx) => selectExprFor(cname, ptype, idx))
                .join(', ')
            : isU64Type(ret_col_li[0]?.[1]) || isU128Type(ret_col_li[0]?.[1])
              ? 'v::text AS v'
              : isHashType(ret_col_li[0]?.[1])
                ? 'v::bytea AS v'
                : 'v',
        from_clause =
          ret_kind === RET_TABLE || ret_kind === RET_ROW
            ? 'SELECT ' +
              select_list +
              ' FROM '
            : 'SELECT ' + select_list + ' FROM ',
        suffix =
          ret_kind === RET_TABLE || ret_kind === RET_ROW ? '' : ' AS v',
        fn_args = ['query', 'schema', ...arg_li].join(', '),
        body_tail =
          ret_kind === RET_TABLE
            ? 'return row_li'
            : ret_kind === RET_VOID
              ? 'return'
              : 'return row_li[0]?.[0] ?? null',
        body_main =
          ret_kind === RET_ROW
            ? 'return row_li[0] ?? null'
            : body_tail
      export_li.push(
        fn_name +
          ' = async (' +
          fn_args +
          ') => {\n' +
          "  const row_li = await query('" +
          from_clause +
          "' + schemaTable(schema, " +
          JSON.stringify(fn_name) +
          ") + '(" +
          placeholders +
          ')' +
          suffix +
          "', [" +
          arg_li.join(', ') +
          '], ' +
          decode_expr +
          ')\n' +
          '  ' +
          body_main +
          '\n}'
      )
    }
    for (const cmd of cmd_li) {
      const [view_name] = cmd
      export_li.push(
        view_name +
          ' = (query, schema, kind_id, uid, op_id, env_id, ...arg_li) => {\n' +
          '  const all_li = [kind_id, uid ?? 0, op_id ?? 0, env_id ?? null, ...arg_li],\n' +
          "    marks = all_li.map((_, idx) => '$' + (idx + 1)).join(', ')\n" +
          "  return query('INSERT INTO ' + schemaTable(schema, " +
          JSON.stringify(view_name) +
          ") + ' VALUES (' + marks + ')', all_li)\n" +
          '}'
      )
    }
    if (!export_li.length) return '// No API functions in module ' + mod_name + '.\n'
    line_li.push('', 'export const ' + export_li.join(',\n  ') + '\n')
    return line_li.join('\n')
  }
