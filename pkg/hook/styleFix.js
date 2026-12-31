// Yuku-powered AST style fixer: merge consecutive const/export const and drop dual export const + default.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ERR from '@3-/log/ERR.js'
import { parse, walk } from 'yuku'

const SKIP_DIR_SET = new Set([
    'node_modules',
    '.git',
    'gen',
    'dist',
    '.codegraph',
    'runtime',
    'conf.example',
    'tpl'
  ]),
  SKIP_PATH_RE =
    /(?:^|\/)(?:gen|dist|node_modules|\.git|\.codegraph|conf\.example|tpl|pkg\/mod\/captcha\/runtime)(?:\/|$)/,
  isConstDecl = (stmt) => stmt?.type === 'VariableDeclaration' && stmt.kind === 'const',
  isExportConst = (stmt) =>
    stmt?.type === 'ExportNamedDeclaration' && isConstDecl(stmt.declaration),
  declOf = (stmt) => (stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt),
  editsApply = (code, edit_li) => {
    if (!edit_li.length) return code
    const sorted = edit_li.slice().sort((a, b) => b[0] - a[0])
    let out = code,
      last_start = Infinity
    for (let i = 0; i < sorted.length; ++i) {
      const [start, end, text] = sorted[i]
      if (end > last_start) continue
      out = out.slice(0, start) + text + out.slice(end)
      last_start = start
    }
    return out
  },
  stmtRemoveRange = (code, stmt) => {
    let start = stmt.start,
      end = stmt.end
    while (end < code.length && (code[end] === ' ' || code[end] === '\t')) ++end
    if (code[end] === ';') ++end
    while (end < code.length && (code[end] === ' ' || code[end] === '\t')) ++end
    if (code[end] === '\r') ++end
    if (code[end] === '\n') ++end
    while (start > 0 && (code[start - 1] === '\n' || code[start - 1] === '\r')) --start
    return [start, end]
  },
  runMergeEdits = (code, stmt_li, out_li) => {
    let i = 0
    while (i < stmt_li.length) {
      const head = stmt_li[i],
        kind = isConstDecl(head) ? 1 : isExportConst(head) ? 2 : 0
      if (!kind) {
        ++i
        continue
      }
      let j = i + 1
      while (j < stmt_li.length) {
        const next = stmt_li[j],
          next_kind = isConstDecl(next) ? 1 : isExportConst(next) ? 2 : 0
        if (next_kind !== kind) break
        const prev = stmt_li[j - 1],
          prev_end = code[prev.end - 1] === ';' ? prev.end - 1 : prev.end,
          next_first_start = declOf(next).declarations[0].start,
          between = code.slice(prev.end, next.start),
          joiner = between.trim() ? ',' + between : between ? ',' + between : ', '
        out_li.push([prev_end, next_first_start, joiner])
        ++j
      }
      i = j
    }
  },
  constMergePass = (code, file) => {
    const edit_li = []
    runMergeEdits(code, file.program.body, edit_li)
    walk(file.program, {
      BlockStatement(node) {
        if (node.body?.length > 1) runMergeEdits(code, node.body, edit_li)
      },
      SwitchCase(node) {
        if (node.consequent?.length > 1) runMergeEdits(code, node.consequent, edit_li)
      }
    })
    return editsApply(code, edit_li)
  },
  dualExportPass = (code, file) => {
    const body = file.program.body,
      def_stmt = body.find(
        (stmt) =>
          stmt.type === 'ExportDefaultDeclaration' && stmt.declaration?.type === 'Identifier'
      )
    if (!def_stmt) return code
    const def_id = def_stmt.declaration,
      def_name = def_id.name
    let exp_stmt = null,
      decl_idx = -1
    for (let i = 0; i < body.length; ++i) {
      const stmt = body[i]
      if (!isExportConst(stmt)) continue
      const idx = stmt.declaration.declarations.findIndex(
        (d) => d.id?.type === 'Identifier' && d.id.name === def_name
      )
      if (idx !== -1) {
        exp_stmt = stmt
        decl_idx = idx
        break
      }
    }
    if (!exp_stmt) return code
    const binding = file.rootScope?.find(def_name),
      refs = binding?.references ?? [],
      has_other_ref = refs.some((ref) => {
        const node = ref.node
        if (!node) return false
        return node.start !== def_id.start || node.end !== def_id.end
      }),
      decl_li = exp_stmt.declaration.declarations,
      target = decl_li[decl_idx],
      init_src_raw = target.init ? code.slice(target.init.start, target.init.end) : 'undefined',
      init_src =
        target.init?.type === 'SequenceExpression' ? '(' + init_src_raw + ')' : init_src_raw

    if (decl_li.length === 1) {
      if (!has_other_ref) {
        const [rm_start, rm_end] = stmtRemoveRange(code, def_stmt)
        return editsApply(code, [
          [exp_stmt.start, exp_stmt.end, 'export default ' + init_src],
          [rm_start, rm_end, '\n']
        ])
      }
      // Keep local const when referenced internally; remove only the leading `export ` keyword.
      return editsApply(code, [[exp_stmt.start, exp_stmt.declaration.start, '']])
    }

    const sliceDecl = (d) => code.slice(d.start, d.end),
      before_li = decl_li.slice(0, decl_idx).map(sliceDecl),
      after_li = decl_li.slice(decl_idx + 1).map(sliceDecl)
    if (!has_other_ref) {
      const remain_src = [...before_li, ...after_li].join(', ')
      return editsApply(code, [
        [exp_stmt.start, exp_stmt.end, 'export const ' + remain_src],
        [def_stmt.start, def_stmt.end, 'export default ' + init_src]
      ])
    }
    const part_li = []
    if (before_li.length) part_li.push('export const ' + before_li.join(', '))
    part_li.push('const ' + sliceDecl(target))
    if (after_li.length) part_li.push('export const ' + after_li.join(', '))
    return editsApply(code, [[exp_stmt.start, exp_stmt.end, part_li.join('\n')]])
  },
  jsWalk = (dir, out_li) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIR_SET.has(name)) continue
      const full = join(dir, name),
        st = statSync(full)
      if (st.isDirectory()) jsWalk(full, out_li)
      else if (name.endsWith('.js')) out_li.push(full)
    }
    return out_li
  }

export const styleTransform = (code, filename = 'file.js') => {
    let cur = code
    for (let i = 0; i < 4; ++i) {
      const file = parse(cur, { path: filename, analyze: true })
      if (file.diagnostics?.length) return [code, false]
      const after_dual = dualExportPass(cur, file)
      if (after_dual !== cur) {
        cur = after_dual
        continue
      }
      const after_merge = constMergePass(cur, file)
      if (after_merge === cur) break
      cur = after_merge
    }
    if (cur === code) return [code, false]
    const check = parse(cur, { path: filename, analyze: false })
    if (check.diagnostics?.length) throw Error('styleFix produced invalid JS for ' + filename)
    return [cur, true]
  },
  styleRun = (cwd = process.cwd(), fix = false, file_li = null) => {
    const abs_cwd = resolve(cwd),
      target_li = file_li
        ? file_li
            .map((f) => resolve(abs_cwd, f))
            .filter(
              (f) =>
                f.endsWith('.js') &&
                existsSync(f) &&
                !SKIP_PATH_RE.test(relative(abs_cwd, f).replaceAll('\\', '/'))
            )
        : jsWalk(abs_cwd, []),
      changed_li = []
    for (let i = 0; i < target_li.length; ++i) {
      const full = target_li[i],
        rel = relative(abs_cwd, full).replaceAll('\\', '/'),
        src = readFileSync(full, 'utf8'),
        [next, changed] = styleTransform(src, rel)
      if (!changed) continue
      changed_li.push(rel)
      if (fix) writeFileSync(full, next)
      else ERR('style: run ./sh/fix.js to normalize ' + rel)
    }
    return [!fix && changed_li.length ? 1 : 0, changed_li]
  }
