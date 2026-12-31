// Deterministic topological sorting with cycle and cross-scope foreign key checks.
import {
  MOD_DEP_LI,
  MOD_DIR,
  MOD_EXTRA_API_LI,
  MOD_NAME,
  MOD_TABLE_LI,
  SQL_FILE_META,
  TBL_API_LI,
  TBL_FK_LI,
  TBL_NAME,
  TBL_OP_LI,
  TBL_SCOPE,
  TBL_SEQ_LI
} from './scan.js'
import { FN_NAME, SCOPE_BASE, SCOPE_TENANT } from './sqlAst.js'

export const TOPO_MOD_LI = 0,
  TOPO_TABLE_LI = 1,
  TOPO_SCOPE_MAP = 2

const WHITE = 0,
  GRAY = 1,
  BLACK = 2,
  topoSort = (node_li, dep_of, label) => {
    const color = new Map(),
      stack = [],
      out_li = [],
      visit = (node) => {
        const state = color.get(node) ?? WHITE
        if (state === BLACK) return
        if (state === GRAY) {
          const idx = stack.indexOf(node),
            cycle = [...stack.slice(idx), node].join(' -> ')
          throw Error('Circular ' + label + ' dependency: ' + cycle)
        }
        color.set(node, GRAY)
        stack.push(node)
        for (const dep of dep_of(node)) visit(dep)
        stack.pop()
        color.set(node, BLACK)
        out_li.push(node)
      }
    for (let i = 0; i < node_li.length; ++i) visit(node_li[i])
    return out_li
  },
  topoBuild = (mod_by_dir, base_dir_set = null) => {
    const dir_li = [...mod_by_dir.keys()],
      dir_order = topoSort(
        dir_li,
        (dir) => mod_by_dir.get(dir)?.[MOD_DEP_LI] ?? [],
        'module'
      ),
      mod_order_li = dir_order.map((dir) => mod_by_dir.get(dir)),
      table_map = new Map(),
      obj_scope_map = new Map()
    for (const mod of mod_order_li) {
      for (const tbl of mod[MOD_TABLE_LI]) {
        const name = tbl[TBL_NAME],
          scope = tbl[TBL_SCOPE]
        if (table_map.has(name))
          throw Error('Duplicate table name across modules: ' + name)
        table_map.set(name, [mod[MOD_NAME], tbl])
        obj_scope_map.set(name, scope)
        for (const seq of tbl[TBL_SEQ_LI]) obj_scope_map.set(seq, scope)
        for (const op_file of tbl[TBL_OP_LI]) {
          const fn = op_file[SQL_FILE_META]?.[FN_NAME]
          if (fn) obj_scope_map.set(fn, scope)
        }
        for (const api_file of tbl[TBL_API_LI]) {
          const fn = api_file[SQL_FILE_META]?.[FN_NAME]
          if (fn) obj_scope_map.set(fn, scope)
        }
      }
      const extra_scope =
        mod[MOD_TABLE_LI].length > 0 && mod[MOD_TABLE_LI].every((t) => t[TBL_SCOPE] === SCOPE_BASE)
          ? SCOPE_BASE
          : SCOPE_TENANT
      for (const api_file of mod[MOD_EXTRA_API_LI] ?? []) {
        const fn = api_file[SQL_FILE_META]?.[FN_NAME]
        if (fn) obj_scope_map.set(fn, extra_scope)
      }
    }
    const table_name_li = [...table_map.keys()],
      mod_by_table = new Map()
    for (const mod of mod_order_li) {
      for (const tbl of mod[MOD_TABLE_LI]) mod_by_table.set(tbl[TBL_NAME], mod)
    }
    const table_dep_of = (name) => {
        const [, tbl] = table_map.get(name),
          scope = tbl[TBL_SCOPE],
          dep_li = []
        for (const fk of tbl[TBL_FK_LI]) {
          if (!table_map.has(fk)) continue
          const [, target_tbl] = table_map.get(fk),
            target_scope = target_tbl[TBL_SCOPE],
            target_mod = mod_by_table.get(fk),
            target_in_base = base_dir_set ? base_dir_set.has(target_mod?.[MOD_DIR]) : false
          if (scope === SCOPE_BASE && target_scope === SCOPE_TENANT && !target_in_base)
            throw Error(
              'Invalid cross-scope foreign key: base table ' +
                name +
                ' references tenant table ' +
                fk
            )
          dep_li.push(fk)
        }
        return dep_li
      },
      ordered_name_li = topoSort(table_name_li, table_dep_of, 'table'),
      table_order_li = ordered_name_li.map((name) => table_map.get(name))
    return [mod_order_li, table_order_li, obj_scope_map]
  }

export default topoBuild
