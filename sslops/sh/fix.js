#!/usr/bin/env node
import checkRun from '@anydb.run/hook/check'
import ROOT from './lib/dir/ROOT.js'

const code = checkRun(ROOT, true, false)
if (code) process.exit(code)
