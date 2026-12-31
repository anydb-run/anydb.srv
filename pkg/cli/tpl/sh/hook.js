#!/usr/bin/env node
import hookCmd from '@anydb.run/hook'
import ROOT from './lib/dir/ROOT.js'

const code = await hookCmd(process.argv[2] || 'install', ROOT)
if (code) process.exit(code)
