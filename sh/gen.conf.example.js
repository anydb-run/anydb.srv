#!/usr/bin/env node
// Generate sslops/conf.example from sslops/conf by masking string values via AST parsing.
import { join } from 'node:path'
import log from '@3-/log'
import confExampleGen from '@anydb.run/gen/confExample.js'
import ROOT from './lib/dir/ROOT.js'

const SRC_DIR = join(ROOT, 'sslops/conf'),
  DST_DIR = join(ROOT, 'sslops/conf.example'),
  file_li = await confExampleGen(SRC_DIR, DST_DIR)

log('generated sslops/conf.example (' + file_li.length + ' files): ' + file_li.join(', '))
