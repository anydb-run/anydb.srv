// PostgreSQL AST parsing, analysis, and schema-aware rewriting via pgsql-parser.
import { parse, deparse } from 'pgsql-parser'

export const BASE_MARK = '__BASE_SCHEMA__',
  TENANT_MARK = '__TENANT_SCHEMA__',
  DDL_TABLE = 0,
  DDL_FK_LI = 1,
  DDL_SEQ_LI = 2,
  DDL_IDX_LI = 3,
  FN_NAME = 0,
  FN_PARAM_LI = 1,
  FN_RET_KIND = 2,
  FN_RET_COL_LI = 3,
  FN_WRITE_LI = 4,
  RET_SCALAR = 0,
  RET_ROW = 1,
  RET_TABLE = 2,
  RET_VOID = 3,
  SCOPE_BASE = 1,
  SCOPE_TENANT = 2,
  typeNameJoin = (type_name) => {
    if (!type_name?.names) return ''
    const parts = type_name.names
      .map((node) => node.String?.sval ?? '')
      .filter(Boolean)
    if (parts.length === 2 && parts[0] === 'pg_catalog') return parts[1]
    return parts.join('.')
  },
  isPlainIdent = (name) => typeof name === 'string' && name.length > 0,
  walkNode = (node, visit) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; ++i) walkNode(node[i], visit)
      return
    }
    visit(node)
    for (const key of Object.keys(node)) walkNode(node[key], visit)
  },
  strVal = (node) => node?.String?.sval ?? '',
  identNameLast = (name_li) => {
    if (!Array.isArray(name_li) || !name_li.length) return ''
    return strVal(name_li[name_li.length - 1])
  },
  fnBodyFind = (stmt) => {
    for (const opt of stmt.options ?? []) {
      const def = opt.DefElem
      if (def?.defname === 'as') {
        const arg = def.arg
        if (arg?.List?.items?.length) return strVal(arg.List.items[0])
        if (arg?.String) return arg.String.sval
      }
    }
    return ''
  },
  fnLangFind = (stmt) => {
    for (const opt of stmt.options ?? []) {
      const def = opt.DefElem
      if (def?.defname === 'language')
        return strVal(def.arg).toLowerCase()
    }
    return ''
  },
  writeTargetsCollect = (ast, out_set) => {
    walkNode(ast, (node) => {
      const ins = node.InsertStmt
      if (ins?.relation?.relname) out_set.add(ins.relation.relname)
      const upd = node.UpdateStmt
      if (upd?.relation?.relname) out_set.add(upd.relation.relname)
      const del = node.DeleteStmt
      if (del?.relation?.relname) out_set.add(del.relation.relname)
      const tr = node.TruncateStmt
      if (tr?.relations) {
        for (const item of tr.relations) {
          if (item.RangeVar?.relname) out_set.add(item.RangeVar.relname)
        }
      }
    })
  },
  sqlParse = (sql) => parse(sql),
  sqlDeparse = (ast) => deparse(ast),
  ddlAnalyze = async (sql) => {
    const ast = await parse(sql),
      fk_set = new Set(),
      seq_li = [],
      idx_li = []
    let table_name = ''
    for (const raw of ast.stmts ?? []) {
      const stmt = raw.stmt
      if (stmt?.CreateSeqStmt?.sequence?.relname)
        seq_li.push(stmt.CreateSeqStmt.sequence.relname)
      if (stmt?.IndexStmt?.idxname) idx_li.push(stmt.IndexStmt.idxname)
      const create = stmt?.CreateStmt
      if (!create) continue
      if (!table_name && create.relation?.relname)
        table_name = create.relation.relname
      walkNode(create, (node) => {
        const con = node.Constraint
        if (con?.contype === 'CONSTR_FOREIGN' && con.pktable?.relname)
          fk_set.add(con.pktable.relname)
      })
    }
    if (table_name) fk_set.delete(table_name)
    return [table_name, [...fk_set], seq_li, idx_li]
  },
  fnAnalyze = async (sql) => {
    const ast = await parse(sql),
      entry = (ast.stmts ?? []).find((raw) => raw.stmt?.CreateFunctionStmt)
    if (!entry) throw Error('SQL file does not contain CREATE FUNCTION')
    const stmt = entry.stmt.CreateFunctionStmt,
      fn_name = identNameLast(stmt.funcname),
      param_li = [],
      ret_col_li = [],
      write_set = new Set()
    let has_out = false
    for (const item of stmt.parameters ?? []) {
      const param = item.FunctionParameter
      if (!param) continue
      const mode = param.mode ?? 'FUNC_PARAM_IN',
        pname = param.name ?? '',
        ptype = typeNameJoin(param.argType)
      if (mode === 'FUNC_PARAM_TABLE') {
        ret_col_li.push([pname, ptype])
      } else if (mode === 'FUNC_PARAM_OUT') {
        has_out = true
        ret_col_li.push([pname, ptype])
      } else if (mode === 'FUNC_PARAM_INOUT') {
        has_out = true
        param_li.push([pname, ptype])
        ret_col_li.push([pname, ptype])
      } else {
        param_li.push([pname, ptype])
      }
    }
    let ret_kind = RET_SCALAR
    if (stmt.returnType) {
      const rtype = typeNameJoin(stmt.returnType)
      if (rtype === 'void') ret_kind = RET_VOID
      else if (stmt.returnType.setof && ret_col_li.length) ret_kind = RET_TABLE
      else if (has_out) ret_kind = RET_ROW
      else {
        ret_kind = stmt.returnType.setof ? RET_TABLE : RET_SCALAR
        ret_col_li.push(['', rtype])
      }
    } else if (has_out) {
      ret_kind = RET_ROW
    }
    const lang = fnLangFind(stmt),
      body = fnBodyFind(stmt)
    if (lang === 'sql' && body.trim()) {
      const body_ast = await parse(body)
      writeTargetsCollect(body_ast, write_set)
    } else if (lang === 'plpgsql' && body.trim()) {
      const target_re =
        /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+(?:"?[a-z_][a-z0-9_]*"?\.)?"?([a-z_][a-z0-9_]*)"?/gi
      for (const m of body.matchAll(target_re)) write_set.add(m[1])
    }
    return [fn_name, param_li, ret_kind, ret_col_li, [...write_set]]
  },
  scopeMarkOf = (name, obj_scope_map) => {
    const scope = obj_scope_map.get(name)
    if (scope === SCOPE_BASE) return BASE_MARK
    if (scope === SCOPE_TENANT) return TENANT_MARK
    return ''
  },
  rangeVarRewrite = (rv, obj_scope_map) => {
    if (!rv?.relname || rv.schemaname) return
    const mark = scopeMarkOf(rv.relname, obj_scope_map)
    if (mark) rv.schemaname = mark
  },
  nextvalRewrite = (node, obj_scope_map) => {
    const fc = node.FuncCall
    if (!fc) return
    const fname = identNameLast(fc.funcname)
    if (fname === 'nextval' && fc.args?.length) {
      const str = fc.args[0]?.A_Const?.sval
      if (str?.sval && !str.sval.includes('.')) {
        const mark = scopeMarkOf(str.sval, obj_scope_map)
        if (mark) str.sval = '"' + mark + '"."' + str.sval + '"'
      }
      return
    }
    if (fc.funcname?.length === 1 && isPlainIdent(fname)) {
      const mark = scopeMarkOf(fname, obj_scope_map)
      if (mark) fc.funcname.unshift({ String: { sval: mark } })
    }
  },
  funcSetSearchPath = (stmt) => {
    const existing = (stmt.options ?? []).some(
      (opt) =>
        opt.DefElem?.defname === 'set' &&
        opt.DefElem?.arg?.VariableSetStmt?.name === 'search_path'
    )
    if (existing) return
    stmt.options ??= []
    stmt.options.push({
      DefElem: {
        defname: 'set',
        arg: {
          VariableSetStmt: {
            kind: 'VAR_SET_VALUE',
            name: 'search_path',
            args: [
              { A_Const: { sval: { sval: TENANT_MARK } } },
              { A_Const: { sval: { sval: BASE_MARK } } },
              { A_Const: { sval: { sval: 'public' } } },
              { A_Const: { sval: { sval: 'pg_catalog' } } }
            ]
          }
        }
      }
    })
  },
  astScopeRewrite = async (ast, obj_scope_map) => {
    // Collect local CTE names so they are never schema-qualified.
    const cte_set = new Set()
    walkNode(ast, (node) => {
      if (node.CommonTableExpr?.ctename)
        cte_set.add(node.CommonTableExpr.ctename)
    })
    walkNode(ast, (node) => {
      if (node.RangeVar && !cte_set.has(node.RangeVar.relname))
        rangeVarRewrite(node.RangeVar, obj_scope_map)
      if (node.CreateStmt?.relation)
        rangeVarRewrite(node.CreateStmt.relation, obj_scope_map)
      if (node.ViewStmt?.view)
        rangeVarRewrite(node.ViewStmt.view, obj_scope_map)
      if (node.AlterTableStmt?.relation)
        rangeVarRewrite(node.AlterTableStmt.relation, obj_scope_map)
      if (node.InsertStmt?.relation && !cte_set.has(node.InsertStmt.relation.relname))
        rangeVarRewrite(node.InsertStmt.relation, obj_scope_map)
      if (node.UpdateStmt?.relation && !cte_set.has(node.UpdateStmt.relation.relname))
        rangeVarRewrite(node.UpdateStmt.relation, obj_scope_map)
      if (node.DeleteStmt?.relation && !cte_set.has(node.DeleteStmt.relation.relname))
        rangeVarRewrite(node.DeleteStmt.relation, obj_scope_map)
      if (node.AlterSeqStmt?.sequence)
        rangeVarRewrite(node.AlterSeqStmt.sequence, obj_scope_map)
      if (node.CreateSeqStmt?.sequence)
        rangeVarRewrite(node.CreateSeqStmt.sequence, obj_scope_map)
      if (node.Constraint?.pktable)
        rangeVarRewrite(node.Constraint.pktable, obj_scope_map)
      if (node.IndexStmt?.relation)
        rangeVarRewrite(node.IndexStmt.relation, obj_scope_map)
      if (node.CreateTrigStmt?.relation)
        rangeVarRewrite(node.CreateTrigStmt.relation, obj_scope_map)
      if (node.DropStmt?.removeType === 'OBJECT_TRIGGER') {
        for (const obj of node.DropStmt.objects ?? []) {
          const items = obj?.List?.items
          if (items?.length === 2 && items[0]?.String?.sval) {
            const mark = scopeMarkOf(items[0].String.sval, obj_scope_map)
            if (mark) items.unshift({ String: { sval: mark } })
          }
        }
      }
      if (node.CreateTrigStmt?.funcname?.length === 1) {
        const fname = identNameLast(node.CreateTrigStmt.funcname),
          mark = scopeMarkOf(fname, obj_scope_map)
        if (mark)
          node.CreateTrigStmt.funcname.unshift({ String: { sval: mark } })
      }
      if (node.DefElem?.defname === 'owned_by' && node.DefElem.arg?.List?.items) {
        const items = node.DefElem.arg.List.items
        if (items.length === 2) {
          const tbl = strVal(items[0]),
            mark = scopeMarkOf(tbl, obj_scope_map)
          if (mark) items.unshift({ String: { sval: mark } })
        }
      }
      nextvalRewrite(node, obj_scope_map)
    })
    for (const raw of ast.stmts ?? []) {
      const fn = raw.stmt?.CreateFunctionStmt
      if (!fn) continue
      if (fn.funcname?.length === 1) {
        const fname = identNameLast(fn.funcname),
          mark = scopeMarkOf(fname, obj_scope_map)
        if (mark) fn.funcname.unshift({ String: { sval: mark } })
      }
      const lang = fnLangFind(fn)
      if (lang === 'sql') {
        for (const opt of fn.options ?? []) {
          const def = opt.DefElem
          if (def?.defname !== 'as') continue
          const item = def.arg?.List?.items?.[0]?.String
          if (!item?.sval?.trim()) continue
          const body_ast = await parse(item.sval)
          await astScopeRewrite(body_ast, obj_scope_map)
          item.sval = await deparse(body_ast)
        }
      }
      funcSetSearchPath(fn)
    }
  },
  sqlSchemaRewrite = async (sql, obj_scope_map) => {
    const ast = await parse(sql)
    await astScopeRewrite(ast, obj_scope_map)
    return deparse(ast)
  },
  sqlTemplateApply = (tpl, tenant_schema, base_schema) =>
    tpl
      .replaceAll(TENANT_MARK, tenant_schema)
      .replaceAll(BASE_MARK, base_schema)
