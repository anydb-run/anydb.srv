// Convention-based module and mod.js directory scanner.
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import read from '@1-/read'
import {
  ddlAnalyze,
  fnAnalyze,
  SCOPE_BASE,
  SCOPE_TENANT
} from './sqlAst.js'
import routeAnalyze from './routeAst.js'

export const MOD_NAME = 0,
  MOD_SPEC = 1,
  MOD_DIR = 2,
  MOD_DEP_LI = 3,
  MOD_HAS_INIT = 4,
  MOD_BASE_TABLE_LI = 5,
  MOD_TABLE_LI = 6,
  MOD_EXTRA_API_LI = 7,
  MOD_ROUTE_LI = 8,
  MOD_UPGRADE_LI = 9,
  TBL_NAME = 0,
  TBL_SCOPE = 1,
  TBL_DDL_SQL = 2,
  TBL_FK_LI = 3,
  TBL_SEQ_LI = 4,
  TBL_IDX_LI = 5,
  TBL_OP_LI = 6,
  TBL_TRIGGER_LI = 7,
  TBL_API_LI = 8,
  UPG_VER = 0,
  UPG_KIND = 1,
  UPG_PATH = 2,
  SQL_FILE_NAME = 0,
  SQL_FILE_PATH = 1,
  SQL_FILE_TEXT = 2,
  SQL_FILE_META = 3,
  ROUTE_URL = 0,
  ROUTE_FILE = 1,
  ROUTE_HANDLER_LI = 2,
  CONF_BASE_SCHEMA = 0,
  CONF_SELF_MOD_LI = 1,
  CONF_SITE_MOD_LI = 2,
  CONF_SITE_OPT_LI = 3

const UPGRADE_RE = /^([1-9][0-9]*)\.(js|sql)$/,
  isDir = (path) => existsSync(path) && statSync(path).isDirectory(),
  isFile = (path) => existsSync(path) && statSync(path).isFile(),
  dirList = (dir) => (isDir(dir) ? readdirSync(dir).sort() : []),
  sqlDirRead = async (dir, analyze) => {
    const out_li = []
    for (const name of dirList(dir)) {
      if (!name.endsWith('.sql')) continue
      const file = join(dir, name),
        text = await read(file),
        meta = analyze ? await analyze(text) : null
      out_li.push([name.slice(0, -4), file, text, meta])
    }
    return out_li
  },
  upgradeDirRead = (dir, table_name) => {
    if (!isDir(dir)) return []
    const seen = new Map()
    for (const name of dirList(dir)) {
      const m = UPGRADE_RE.exec(name)
      if (!m)
        throw Error('Invalid upgrade file ' + join(dir, name) + ' for ' + table_name)
      const ver = Number(m[1]),
        kind = m[2]
      if (ver < 2)
        throw Error('Upgrade version must start at 2 in ' + join(dir, name))
      if (seen.has(ver))
        throw Error(
          'Duplicate upgrade version ' + ver + ' for table ' + table_name
        )
      seen.set(ver, [ver, kind, join(dir, name)])
    }
    const sorted = [...seen.values()].sort((a, b) => a[UPG_VER] - b[UPG_VER])
    for (let i = 0; i < sorted.length; ++i) {
      const expected = i + 2
      if (sorted[i][UPG_VER] !== expected)
        throw Error(
          'Non-contiguous upgrade version for table ' +
            table_name +
            ': expected ' +
            expected +
            ', got ' +
            sorted[i][UPG_VER]
        )
    }
    return sorted
  },
  routeWalk = async (root, dir, out_li) => {
    for (const name of dirList(dir)) {
      const full = join(dir, name)
      if (isDir(full)) {
        await routeWalk(root, full, out_li)
        continue
      }
      if (!name.endsWith('.js')) continue
      const rel = full.slice(root.length).replaceAll('\\', '/'),
        url = rel.replace(/\/index\.js$/, '').replace(/\.js$/, '') || '/',
        code = await read(full),
        handler_li = routeAnalyze(code, full)
      out_li.push([url, full, handler_li])
    }
  },
  moduleDirResolve = (spec, from_dir) => {
    if (spec.startsWith('.') || isAbsolute(spec)) {
      const target = resolve(from_dir, spec)
      if (!isDir(target)) throw Error('Module directory not found: ' + target)
      return realpathSync(target)
    }
    const req = createRequire(join(from_dir, 'package.json'))
    try {
      const dep_file = req.resolve(spec + '/dep.js')
      return realpathSync(dirname(dep_file))
    } catch {}
    try {
      const pkg_file = req.resolve(spec + '/package.json')
      return realpathSync(dirname(pkg_file))
    } catch {}
    const parts = spec.split('/'),
      pkg_name = spec.startsWith('@')
        ? parts.slice(0, 2).join('/')
        : parts[0],
      sub_path = spec.slice(pkg_name.length + 1),
      pkg_dir = dirname(req.resolve(pkg_name + '/package.json')),
      candidate = join(pkg_dir, sub_path)
    if (isDir(candidate)) return realpathSync(candidate)
    throw Error('Cannot resolve module specifier: ' + spec + ' from ' + from_dir)
  },
  modNameFromSpec = (spec, dir) => {
    if (spec.startsWith('.') || isAbsolute(spec)) return basename(dir)
    const parts = spec.split('/')
    return parts[parts.length - 1]
  }

export const modRead = async (spec, from_dir) => {
    const dir = moduleDirResolve(spec, from_dir),
      dep_file = join(dir, 'dep.js'),
      init_file = join(dir, 'init.js'),
      scope_file = join(dir, 'scope.js'),
      dep_raw = isFile(dep_file)
        ? (await import(pathToFileURL(dep_file).href)).default ?? []
        : [],
      base_table_li = isFile(scope_file)
        ? (await import(pathToFileURL(scope_file).href)).default ?? []
        : [],
      base_set = new Set(base_table_li),
      pg_dir = join(dir, 'pg'),
      mod_name = modNameFromSpec(spec, dir),
      upgrade_li = upgradeDirRead(join(pg_dir, 'upgrade'), mod_name),
      table_li = []
    for (const entry of dirList(pg_dir)) {
      if (entry === 'api' || entry === 'upgrade') continue
      const tdir = join(pg_dir, entry)
      if (!isDir(tdir)) continue
      const ddl_path = join(tdir, 'ddl.sql')
      if (!isFile(ddl_path))
        throw Error('Missing ddl.sql in ' + tdir)
      const ddl_sql = await read(ddl_path),
        [parsed_name, fk_li, seq_li, idx_li] = await ddlAnalyze(ddl_sql),
        table_name = parsed_name || entry,
        scope = base_set.has(table_name) ? SCOPE_BASE : SCOPE_TENANT,
        op_li = await sqlDirRead(join(tdir, 'op'), fnAnalyze),
        trigger_li = await sqlDirRead(join(tdir, 'trigger'), null),
        api_li = await sqlDirRead(join(tdir, 'api'), fnAnalyze)
      table_li.push([
        table_name,
        scope,
        ddl_sql,
        fk_li,
        seq_li,
        idx_li,
        op_li,
        trigger_li,
        api_li
      ])
    }
    const extra_api_li = await sqlDirRead(join(pg_dir, 'api'), fnAnalyze),
      route_li = [],
      route_dir = join(dir, 'route')
    if (isDir(route_dir)) await routeWalk(route_dir, route_dir, route_li)
    const dep_li = dep_raw.map((dep) => moduleDirResolve(dep, dir))
    return [
      mod_name,
      spec,
      dir,
      dep_li,
      isFile(init_file),
      base_table_li,
      table_li,
      extra_api_li,
      route_li,
      upgrade_li
    ]
  },
  appConfRead = async (app_dir) => {
    const conf_path = join(app_dir, 'mod.js')
    if (!isFile(conf_path))
      return ['site', [], [], []]
    const mod = await import(pathToFileURL(conf_path).href + '?t=' + Date.now())
    return [
      mod.SCHEMA ?? 'site',
      mod.SELF ?? mod.BASE ?? [],
      mod.SITE ?? [],
      mod.SITE_OPTION ?? []
    ]
  },
  modGraphScan = async (app_dir, spec_li) => {
    const by_dir = new Map(),
      queue = spec_li.map((spec) => [spec, app_dir])
    while (queue.length) {
      const [spec, from_dir] = queue.shift(),
        dir = moduleDirResolve(spec, from_dir)
      if (by_dir.has(dir)) continue
      const info = await modRead(spec, from_dir)
      by_dir.set(dir, info)
      for (const dep_dir of info[MOD_DEP_LI]) {
        if (!by_dir.has(dep_dir)) queue.push([dep_dir, info[MOD_DIR]])
      }
    }
    return by_dir
  }
