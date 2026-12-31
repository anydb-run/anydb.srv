// Safe /etc/hosts marker-block management with strict domain validation and explicit sudo writes.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import open from '@anydb.run/pg/sql'
import { schemaAssert, schemaTable } from '@anydb.run/pg/schema'
import { confEnvLoad } from '../lib/conf.js'
import { pgUrlResolve } from '../lib/pgUrl.js'

const MARK_BEGIN = '# BEGIN anydb-srv',
  MARK_END = '# END anydb-srv',
  HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/,
  HOSTS_PATH = '/etc/hosts',
  hostAssert = (raw) => {
    const host = String(raw ?? '')
      .trim()
      .toLowerCase()
    if (!HOST_RE.test(host) || host.length > 253) throw Error('Invalid domain name: ' + host)
    return host
  },
  blockParse = (text) => {
    const begin = text.indexOf(MARK_BEGIN),
      end = text.indexOf(MARK_END)
    if (begin === -1 || end === -1 || end < begin) return [text, [], '']
    const before = text.slice(0, begin).replace(/\n*$/, ''),
      after = text.slice(end + MARK_END.length).replace(/^\n*/, ''),
      inner = text.slice(begin + MARK_BEGIN.length, end),
      host_set = new Set(),
      line_li = inner.split('\n')
    for (let i = 0; i < line_li.length; ++i) {
      const part_li = line_li[i].trim().split(/\s+/)
      if (part_li.length >= 2 && part_li[0] === '127.0.0.1') {
        for (let j = 1; j < part_li.length; ++j) {
          const h = part_li[j].toLowerCase()
          if (HOST_RE.test(h)) host_set.add(h)
        }
      }
    }
    return [before, [...host_set].sort(), after]
  },
  blockRender = (before, host_li, after) => {
    const part_li = []
    if (before.trim()) part_li.push(before.trimEnd())
    if (host_li.length) {
      const entry_li = host_li.map((h) => '127.0.0.1 ' + h)
      part_li.push(MARK_BEGIN + '\n' + entry_li.join('\n') + '\n' + MARK_END)
    }
    if (after.trim()) part_li.push(after.trimStart())
    return part_li.join('\n\n') + '\n'
  },
  hostsWriteSudo = (content) => {
    const res = spawnSync('sudo', ['tee', HOSTS_PATH], {
      input: content,
      encoding: 'utf8',
      stdio: ['pipe', 'ignore', 'pipe']
    })
    if (res.status !== 0) throw Error('sudo tee /etc/hosts failed: ' + (res.stderr || '').trim())
  }

export const hostsBlockUpdate = (text, add_li = [], rm_li = []) => {
    const [before, cur_li, after] = blockParse(text),
      set = new Set(cur_li)
    for (let i = 0; i < add_li.length; ++i) set.add(hostAssert(add_li[i]))
    for (let i = 0; i < rm_li.length; ++i) set.delete(hostAssert(rm_li[i]))
    return blockRender(before, [...set].sort(), after)
  },
  hostsBlockClean = (text) => {
    const [before, , after] = blockParse(text)
    return blockRender(before, [], after)
  },
  hostAdd = (domain_li) => {
    const cur = readFileSync(HOSTS_PATH, 'utf8'),
      next = hostsBlockUpdate(cur, domain_li, [])
    hostsWriteSudo(next)
    return domain_li.map(hostAssert)
  },
  hostRm = (domain_li) => {
    const cur = readFileSync(HOSTS_PATH, 'utf8'),
      next = hostsBlockUpdate(cur, [], domain_li)
    hostsWriteSudo(next)
    return domain_li.map(hostAssert)
  },
  hostClean = () => {
    const cur = readFileSync(HOSTS_PATH, 'utf8'),
      next = hostsBlockClean(cur)
    hostsWriteSudo(next)
  },
  hostSync = async (pg_url, base_schema) => {
    schemaAssert(base_schema)
    await using db = await open(pg_url)
    const [query] = db,
      row_li = await query(
        'SELECT host FROM ' + schemaTable(base_schema, 'site_host') + ' ORDER BY host'
      ),
      host_li = row_li.map(([h]) => h),
      cur = readFileSync(HOSTS_PATH, 'utf8'),
      [before, , after] = blockParse(cur),
      next = blockRender(before, host_li.map(hostAssert), after)
    hostsWriteSudo(next)
    return host_li
  }

export default async (action, dir, base = 'site', domain_li = [], env_name = 'dev') => {
  if (action === 'add') return hostAdd(domain_li)
  if (action === 'rm') return hostRm(domain_li)
  if (action === 'clean') {
    hostClean()
    return ['cleaned anydb-srv hosts block']
  }
  if (action === 'sync') {
    const env_obj = await confEnvLoad(dir, env_name)
    return hostSync(pgUrlResolve(env_obj), base)
  }
  throw Error('Usage: anydb-srv host <add|rm|sync|clean> [domains...]')
}
