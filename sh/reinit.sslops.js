#!/usr/bin/env node
// Wipe and re-scaffold sslops/ from pkg/cli/tpl/ while preserving sslops business files.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import log from '@3-/log'
import kill, { KILL_WRITE } from '@anydb.run/kill'
import initRun from '@anydb.run/cli/src/cmd/init.js'
import genRun from '@anydb.run/cli/src/cmd/gen.js'
import ROOT from './lib/dir/ROOT.js'

const SSLOPS_DIR = join(ROOT, 'sslops'),
  KEEP_BASE_LI = ['mod', 'test', 'mod.js', 'worker.js', 'conf.example', 'README.md'],
  KEEP_CONF_LI = ['conf/docker/env', 'conf/dev.js'],
  sortObj = (obj) =>
    Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  workspaceDepsPatch = (deps) => {
    const out = {}
    for (const [name, ver] of Object.entries(deps ?? {}))
      out[name] = name.startsWith('@anydb.run/') ? 'workspace:*' : ver
    return out
  },
  workspacePkgPatch = (pkg_path, prev_deps = {}) => {
    const pkg = JSON.parse(readFileSync(pkg_path, 'utf8'))
    pkg.name = 'anydb-srv-sslops'
    pkg.dependencies = sortObj(
      workspaceDepsPatch({
        ...prev_deps,
        ...pkg.dependencies
      })
    )
    pkg.devDependencies = sortObj({
      ...workspaceDepsPatch(pkg.devDependencies),
      '@anydb.run/build': 'workspace:*',
      '@anydb.run/gen': 'workspace:*'
    })
    writeFileSync(pkg_path, JSON.stringify(pkg, null, 2) + '\n')
  },
  copyIfExists = (src_root, dst_root, rel_li) => {
    for (let i = 0; i < rel_li.length; ++i) {
      const rel = rel_li[i],
        src = join(src_root, rel),
        dst = join(dst_root, rel)
      if (!existsSync(src)) continue
      rmSync(dst, { recursive: true, force: true })
      cpSync(src, dst, { recursive: true, force: true, preserveTimestamps: true })
    }
  },
  reinitSslops = async (keep_conf = false) => {
    const has_conf_repo = existsSync(join(SSLOPS_DIR, 'conf/.git')),
      keep_li = has_conf_repo
        ? [...KEEP_BASE_LI, 'conf']
        : keep_conf
          ? [...KEEP_BASE_LI, ...KEEP_CONF_LI]
          : KEEP_BASE_LI,
      backup_dir = mkdtempSync(join(tmpdir(), 'anydb-sslops-reinit-')),
      prev_pkg_path = join(SSLOPS_DIR, 'package.json'),
      prev_deps = existsSync(prev_pkg_path)
        ? (JSON.parse(readFileSync(prev_pkg_path, 'utf8')).dependencies ?? {})
        : {}
    try {
      await kill(SSLOPS_DIR, [[KILL_WRITE, false]])
      if (existsSync(SSLOPS_DIR)) {
        log('backing up ' + keep_li.join(', '))
        for (let i = 0; i < keep_li.length; ++i) {
          const src = join(SSLOPS_DIR, keep_li[i])
          if (!existsSync(src)) continue
          const dst = join(backup_dir, keep_li[i])
          cpSync(src, dst, { recursive: true, force: true, preserveTimestamps: true })
        }
        log('removing ' + SSLOPS_DIR)
        rmSync(SSLOPS_DIR, { recursive: true, force: true })
      }
      log('scaffolding fresh sslops/ from template')
      await initRun(SSLOPS_DIR, false)
      workspacePkgPatch(join(SSLOPS_DIR, 'package.json'), prev_deps)
      if (existsSync(backup_dir)) {
        log('restoring sslops business files')
        copyIfExists(backup_dir, SSLOPS_DIR, keep_li)
      }
      log('linking workspace dependencies via bun i')
      const res = spawnSync('bun', ['i'], { cwd: ROOT, stdio: 'inherit' })
      if (res.status !== 0) throw Error('bun i failed with exit code ' + String(res.status ?? 1))
      const [, mod_li, evt_li] = await genRun(SSLOPS_DIR)
      log(
        'reinit complete: ' +
          mod_li.length +
          ' mods, ' +
          evt_li.length +
          ' events' +
          (keep_conf ? ' (kept conf)' : ' (fresh random conf)')
      )
    } finally {
      rmSync(backup_dir, { recursive: true, force: true })
    }
  }

await reinitSslops(process.argv.slice(2).includes('--keep-conf'))
