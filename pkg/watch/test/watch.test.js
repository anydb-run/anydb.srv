import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import watchMatch, { DEFAULT_IGNORE_RE } from '../match.js'
import linuxWatch from '../platform/linux.js'
import { WATCH_DEBOUNCE, watchDir } from '../index.js'

const waitFor = async (check, timeout_ms = 2000) => {
  const deadline = Date.now() + timeout_ms
  while (!check() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 30))
}

test('watchMatch matches JS/SQL and ignores node_modules, gen, dist, and .git', () => {
  expect(watchMatch('worker.js')).toBe(true)
  expect(watchMatch('mod/sslops/pg/ssl_dns/ddl.sql')).toBe(true)
  expect(watchMatch('node_modules/foo/index.js')).toBe(false)
  expect(watchMatch('mod/foo/node_modules/bar.js')).toBe(false)
  expect(watchMatch('gen/router.js')).toBe(false)
  expect(watchMatch('dist/anydb/worker.js')).toBe(false)
  expect(watchMatch('.git/hooks/pre-commit.js')).toBe(false)
  expect(watchMatch('README.md')).toBe(false)
})

test('watchDir emits changes for JS files and ignores node_modules', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anydb-watch-')),
    nm_dir = join(dir, 'node_modules/pkg'),
    seen_li = []
  mkdirSync(nm_dir, { recursive: true })
  try {
    await using _stop = await watchDir(
      dir,
      (rel) => {
        seen_li.push(rel)
      },
      [[WATCH_DEBOUNCE, 40]]
    )
    await new Promise((done) => setTimeout(done, 120))
    writeFileSync(join(nm_dir, 'ignored.js'), 'export const X = 1\n')
    await new Promise((done) => setTimeout(done, 150))
    expect(seen_li).toEqual([])
    writeFileSync(join(dir, 'app.js'), 'export const A = 1\n')
    await waitFor(() => seen_li.includes('app.js'))
    expect(seen_li).toContain('app.js')
    expect(seen_li.some((p) => p.includes('node_modules'))).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('linux per-directory backend tracks nested new directories and ignores node_modules', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anydb-watch-linux-')),
    nm_dir = join(dir, 'node_modules/pkg'),
    seen_li = []
  mkdirSync(nm_dir, { recursive: true })
  try {
    await using _stop = linuxWatch(dir, DEFAULT_IGNORE_RE, (rel) => {
      seen_li.push(rel)
    })
    writeFileSync(join(nm_dir, 'ignored.js'), 'export const X = 1\n')
    writeFileSync(join(dir, 'root.js'), 'export const R = 1\n')
    await waitFor(() => seen_li.includes('root.js'))
    const nested = join(dir, 'sub/deep')
    mkdirSync(nested, { recursive: true })
    await new Promise((done) => setTimeout(done, 120))
    writeFileSync(join(nested, 'nested.sql'), 'SELECT 1;\n')
    await waitFor(() => seen_li.includes('sub/deep/nested.sql'))
    expect(seen_li).toContain('root.js')
    expect(seen_li).toContain('sub/deep/nested.sql')
    expect(seen_li.some((p) => p.includes('node_modules'))).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
