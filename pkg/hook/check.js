// Unified code quality runner: yuku styleFix, oxlint (--fix), oxfmt, and knip.
import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import ERR from '@3-/log/ERR.js'
import { styleRun } from './styleFix.js'

const SKIP_RE =
    /(?:^|\/)(?:gen|dist|node_modules|\.git|\.codegraph|conf\.example|tpl|pkg\/mod\/captcha\/runtime)(?:\/|$)/,
  FMT_EXT_RE = /\.(?:js|json|jsonc)$/,
  IGNORE_PATTERNS = ['**/gen/**', '**/dist/**', '**/node_modules/**', '**/runtime/**'],
  isExec = (file_path) => {
    try {
      accessSync(file_path, constants.X_OK)
      return true
    } catch {
      return false
    }
  },
  binUpwardFind = (start_dir, name, ext_li) => {
    let cur = resolve(start_dir)
    for (;;) {
      for (let i = 0; i < ext_li.length; ++i) {
        const local = join(cur, 'node_modules/.bin', name + ext_li[i])
        if (existsSync(local) && isExec(local)) return local
      }
      const parent = dirname(cur)
      if (parent === cur) return ''
      cur = parent
    }
  },
  binFind = (cwd, name) => {
    const ext_li = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''],
      from_cwd = binUpwardFind(cwd, name, ext_li)
    if (from_cwd) return from_cwd
    const from_pkg = binUpwardFind(import.meta.dirname, name, ext_li)
    if (from_pkg) return from_pkg
    const dir_li = (process.env.PATH || '').split(delimiter).filter(Boolean)
    for (let i = 0; i < dir_li.length; ++i) {
      for (let j = 0; j < ext_li.length; ++j) {
        const candidate = join(dir_li[i], name + ext_li[j])
        if (existsSync(candidate) && isExec(candidate)) return candidate
      }
    }
    return ''
  },
  run = (cwd, cmd_li) =>
    spawnSync(cmd_li[0], cmd_li.slice(1), { cwd, stdio: 'inherit' }).status === 0,
  stagedFileLi = (cwd) => {
    const res = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], {
      cwd,
      encoding: 'utf8'
    })
    if (res.status !== 0) return []
    return res.stdout.split('\0').filter((file) => file && !SKIP_RE.test(file))
  },
  hasKnipConf = (cwd) =>
    existsSync(join(cwd, 'knip.config.js')) ||
    existsSync(join(cwd, 'knip.json')) ||
    existsSync(join(cwd, 'knip.jsonc')),
  checkRun = (cwd = process.cwd(), fix = false, staged = false) => {
    const oxlint = binFind(cwd, 'oxlint'),
      oxfmt = binFind(cwd, 'oxfmt'),
      knip = binFind(cwd, 'knip')
    if (staged) {
      const staged_li = stagedFileLi(cwd),
        js_li = staged_li.filter((file) => file.endsWith('.js')),
        fmt_li = staged_li.filter((file) => FMT_EXT_RE.test(file)),
        add_set = new Set()
      if (js_li.length) {
        styleRun(cwd, true, js_li)
        if (!oxlint) {
          ERR('check: oxlint not found')
          return 1
        }
        if (!run(cwd, [oxlint, '--fix', ...js_li])) return 1
        for (let i = 0; i < js_li.length; ++i) add_set.add(js_li[i])
      }
      if (fmt_li.length) {
        if (!oxfmt) {
          ERR('check: oxfmt not found')
          return 1
        }
        if (!run(cwd, [oxfmt, '--write', ...fmt_li])) return 1
        for (let i = 0; i < fmt_li.length; ++i) add_set.add(fmt_li[i])
      }
      if (add_set.size && !run(cwd, ['git', 'add', '--', ...add_set])) return 1
    } else {
      const [style_code] = styleRun(cwd, fix)
      if (style_code) return style_code
      if (oxlint) {
        const lint_args = [oxlint]
        if (fix) lint_args.push('--fix')
        for (let i = 0; i < IGNORE_PATTERNS.length; ++i)
          lint_args.push('--ignore-pattern', IGNORE_PATTERNS[i])
        if (!run(cwd, lint_args)) return 1
      }
      if (!oxfmt) {
        ERR('check: oxfmt not found')
        return 1
      }
      if (!run(cwd, [oxfmt, fix ? '--write' : '--check'])) return 1
    }
    if (hasKnipConf(cwd)) {
      if (!knip) {
        ERR('check: knip not found')
        return 1
      }
      if (!run(cwd, [knip])) return 1
    }
    return 0
  }

export default checkRun
