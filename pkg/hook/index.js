// Git pre-commit hook installer and runner for yuku styleFix, oxlint --fix, oxfmt, and knip.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import ERR from '@3-/log/ERR.js'
import write from '@3-/write'
import checkRun from './check.js'

const HOOKS_DIR = '.githooks',
  PRE_COMMIT = '.githooks/pre-commit',
  PRE_COMMIT_SH =
    '#!/bin/sh\n' +
    'if [ -x ./sh/hook.js ]; then\n' +
    '  exec ./sh/hook.js pre-commit\n' +
    'elif [ -x ./node_modules/.bin/anydb-hook ]; then\n' +
    '  exec node ./node_modules/.bin/anydb-hook pre-commit\n' +
    'else\n' +
    '  exec node ./pkg/hook/bin/anydb-hook.js pre-commit\n' +
    'fi\n',
  run = (cwd, cmd_li) =>
    spawnSync(cmd_li[0], cmd_li.slice(1), { cwd, stdio: 'inherit' }).status === 0,
  hookCmd = (action, cwd = process.cwd()) => {
    if (action === 'install') return hookInstall(cwd)
    if (action === 'pre-commit') return hookPreCommit(cwd)
    throw Error('Usage: anydb-hook <install|pre-commit|check|fix> [--dir path]')
  }

export const hookInstall = async (cwd = process.cwd()) => {
    if (!existsSync(join(cwd, '.git'))) return 0
    if (!run(cwd, ['git', 'config', 'core.hooksPath', HOOKS_DIR])) {
      ERR('hook install: could not set core.hooksPath')
      return 1
    }
    const hook_path = join(cwd, PRE_COMMIT)
    mkdirSync(join(cwd, HOOKS_DIR), { recursive: true })
    await write(hook_path, PRE_COMMIT_SH)
    chmodSync(hook_path, 0o755)
    return 0
  },
  hookPreCommit = (cwd = process.cwd()) => checkRun(cwd, true, true)

export default hookCmd
