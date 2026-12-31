#!/usr/bin/env node
// Standalone CLI for installing git hooks and running oxlint, oxfmt, and knip.
import { resolve } from 'node:path'
import ERR from '@3-/log/ERR.js'
import checkRun from '../check.js'
import hookCmd from '../index.js'

const argParse = (argv) => {
    let action = '',
      dir = process.cwd()
    for (let i = 0; i < argv.length; ++i) {
      const arg = argv[i]
      if (arg === '--dir' && i + 1 < argv.length) {
        dir = argv[++i]
      } else if (arg.startsWith('--dir=')) {
        dir = arg.slice(6)
      } else if (!action) {
        action = arg
      } else {
        throw Error('Unexpected argument: ' + arg)
      }
    }
    return [action, resolve(dir)]
  },
  main = async () => {
    const [action, dir] = argParse(process.argv.slice(2))
    if (action === 'check') return checkRun(dir, false, false)
    if (action === 'fix') return checkRun(dir, true, false)
    if (action === 'install' || action === 'pre-commit') return await hookCmd(action, dir)
    ERR('Usage: anydb-hook <install|pre-commit|check|fix> [--dir <path>]')
    return 1
  },
  code = await main()
if (code) process.exit(code)
