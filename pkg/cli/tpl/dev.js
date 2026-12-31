#!/usr/bin/env node
import kill from '@anydb.run/kill'
import ROOT from './sh/lib/dir/ROOT.js'
import cliRun from './sh/lib/run.js'

await kill(ROOT)
await cliRun('dev', ['--watch', ...process.argv.slice(2)])
